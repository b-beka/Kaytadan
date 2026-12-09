/** Rooms: a group with an invite link, an admin (the creator) and a chat. The server admin can manage every room. */
import { randomUUID } from "node:crypto";
import { tx, type DB } from "./db.ts";
import { newInviteCode } from "./crypto.ts";

export const MAX_MESSAGE = 1000;
const PAGE = 50;

export class RoomError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RoomRow { id: string; name: string; owner_id: string; code: string; created_at: number }
export interface Viewer { id: string; isAdmin: boolean }
export interface Message { id: number; userId: string | null; login: string | null; text: string; at: number }

export function makeRooms(db: DB, limits: { maxMembers: number; perUser: number }) {
  const q = {
    room: db.prepare("SELECT id, name, owner_id, code, created_at FROM rooms WHERE id = ?"),
    byCode: db.prepare("SELECT id, name, owner_id, code, created_at FROM rooms WHERE code = ?"),
    insert: db.prepare("INSERT INTO rooms (id, name, owner_id, code, created_at) VALUES (?, ?, ?, ?, ?)"),
    owned: db.prepare("SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ?"),
    rename: db.prepare("UPDATE rooms SET name = ? WHERE id = ?"),
    setCode: db.prepare("UPDATE rooms SET code = ? WHERE id = ?"),
    setOwner: db.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?"),
    remove: db.prepare("DELETE FROM rooms WHERE id = ?"),

    member: db.prepare("SELECT 1 FROM room_members WHERE room_id = ? AND user_id = ?"),
    count: db.prepare("SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?"),
    addMember: db.prepare("INSERT OR IGNORE INTO room_members (room_id, user_id, joined_at) VALUES (?, ?, ?)"),
    dropMember: db.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?"),
    members: db.prepare(`SELECT u.id, u.login, m.joined_at FROM room_members m JOIN users u ON u.id = m.user_id
      WHERE m.room_id = ? ORDER BY m.joined_at, m.rowid`),
    nextOwner: db.prepare("SELECT user_id FROM room_members WHERE room_id = ? AND user_id != ? ORDER BY joined_at, rowid LIMIT 1"),
    mine: db.prepare(`SELECT r.id, r.name, r.owner_id, u.login AS owner,
        (SELECT COUNT(*) FROM room_members x WHERE x.room_id = r.id) AS members,
        (SELECT MAX(created_at) FROM room_messages mm WHERE mm.room_id = r.id) AS last_at
      FROM rooms r JOIN room_members m ON m.room_id = r.id JOIN users u ON u.id = r.owner_id
      WHERE m.user_id = ? ORDER BY COALESCE(last_at, r.created_at) DESC`),
    all: db.prepare(`SELECT r.id, r.name, r.owner_id, u.login AS owner,
        (SELECT COUNT(*) FROM room_members x WHERE x.room_id = r.id) AS members,
        (SELECT MAX(created_at) FROM room_messages mm WHERE mm.room_id = r.id) AS last_at
      FROM rooms r JOIN users u ON u.id = r.owner_id ORDER BY COALESCE(last_at, r.created_at) DESC`),

    lastMessages: db.prepare(`SELECT * FROM (SELECT m.id, m.user_id, u.login, m.text, m.created_at FROM room_messages m
      LEFT JOIN users u ON u.id = m.user_id WHERE m.room_id = ? ORDER BY m.id DESC LIMIT ${PAGE}) ORDER BY id`),
    messagesAfter: db.prepare(`SELECT m.id, m.user_id, u.login, m.text, m.created_at FROM room_messages m
      LEFT JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND m.id > ? ORDER BY m.id LIMIT ${PAGE}`),
    insertMessage: db.prepare("INSERT INTO room_messages (room_id, user_id, text, created_at) VALUES (?, ?, ?, ?)"),
    message: db.prepare("SELECT id, user_id FROM room_messages WHERE id = ? AND room_id = ?"),
    deleteMessage: db.prepare("DELETE FROM room_messages WHERE id = ?"),
  };

  const rowOf = (id: string) => q.room.get(id) as RoomRow | undefined;
  const isMember = (roomId: string, userId: string) => !!q.member.get(roomId, userId);
  const countOf = (roomId: string) => (q.count.get(roomId) as { n: number }).n;
  const freshCode = (): string => {
    for (;;) {
      const code = newInviteCode();
      if (!q.byCode.get(code)) return code;
    }
  };
  type ListRow = { id: string; name: string; owner_id: string; owner: string; members: number; last_at: number | null };
  const listOut = (rows: ListRow[]) => rows.map((r) => ({ id: r.id, name: r.name, owner: r.owner, ownerId: r.owner_id, members: r.members, lastAt: r.last_at }));

  /** What the viewer may do here: members read and write; the room admin and the server admin manage. */
  function access(roomId: string, v: Viewer) {
    const room = rowOf(roomId);
    if (!room) throw new RoomError(404, "Комната не найдена");
    const member = isMember(roomId, v.id);
    const manage = room.owner_id === v.id || v.isAdmin;
    if (!member && !v.isAdmin) throw new RoomError(403, "Вы не участник этой комнаты");
    return { room, member, manage };
  }

  function join(roomId: string, userId: string, now: number) {
    if (isMember(roomId, userId)) return;
    if (countOf(roomId) >= limits.maxMembers) throw new RoomError(409, `Комната заполнена: максимум ${limits.maxMembers} участников`);
    q.addMember.run(roomId, userId, now);
  }

  return {
    limits,
    access,

    create(v: Viewer, name: string, now: number) {
      if (!v.isAdmin && (q.owned.get(v.id) as { n: number }).n >= limits.perUser)
        throw new RoomError(409, `Можно создать не больше ${limits.perUser} комнат`);
      const id = randomUUID();
      tx(db, () => {
        q.insert.run(id, name.trim(), v.id, freshCode(), now);
        q.addMember.run(id, v.id, now);
      });
      return { id };
    },

    mine: (userId: string) => listOut(q.mine.all(userId) as unknown as ListRow[]),
    all: () => listOut(q.all.all() as unknown as ListRow[]),

    view(roomId: string, v: Viewer, urlOf: (code: string) => string) {
      const { room, member, manage } = access(roomId, v);
      const members = (q.members.all(roomId) as unknown as { id: string; login: string; joined_at: number }[]).map((m) => ({
        id: m.id, login: m.login, joinedAt: m.joined_at, owner: m.id === room.owner_id,
      }));
      return {
        id: room.id, name: room.name, ownerId: room.owner_id, member, manage,
        max: limits.maxMembers, members,
        ...(manage ? { code: room.code, url: urlOf(room.code) } : {}),
      };
    },

    /** Shown before joining or signing up: which room the link leads to and whether it has space. */
    preview(code: string) {
      const room = q.byCode.get(code.trim().toUpperCase()) as RoomRow | undefined;
      if (!room) return null;
      const members = countOf(room.id);
      return { name: room.name, members, max: limits.maxMembers, full: members >= limits.maxMembers };
    },

    joinByCode(code: string, userId: string, now: number) {
      const room = q.byCode.get(code.trim().toUpperCase()) as RoomRow | undefined;
      if (!room) throw new RoomError(404, "Ссылка на комнату недействительна");
      tx(db, () => join(room.id, userId, now));
      return { id: room.id, name: room.name };
    },

    /** Leaving as the admin hands the room to the longest-standing member; the last one out deletes it. */
    leave(roomId: string, userId: string) {
      tx(db, () => {
        const room = rowOf(roomId);
        if (!room || !isMember(roomId, userId)) return;
        q.dropMember.run(roomId, userId);
        if (room.owner_id !== userId) return;
        const next = q.nextOwner.get(roomId, userId) as { user_id: string } | undefined;
        if (next) q.setOwner.run(next.user_id, roomId);
        else q.remove.run(roomId);
      });
    },

    kick(roomId: string, v: Viewer, targetId: string) {
      const { room, manage } = access(roomId, v);
      if (!manage) throw new RoomError(403, "Удалять участников может только админ комнаты");
      if (targetId === room.owner_id) throw new RoomError(400, "Нельзя удалить админа комнаты");
      q.dropMember.run(roomId, targetId);
    },

    rename(roomId: string, v: Viewer, name: string) {
      if (!access(roomId, v).manage) throw new RoomError(403, "Переименовать может только админ комнаты");
      q.rename.run(name.trim(), roomId);
    },

    /** A new link; the old one stops working (e.g. it was shared somewhere by mistake). */
    newLink(roomId: string, v: Viewer) {
      if (!access(roomId, v).manage) throw new RoomError(403, "Менять ссылку может только админ комнаты");
      q.setCode.run(freshCode(), roomId);
    },

    remove(roomId: string, v: Viewer) {
      if (!access(roomId, v).manage) throw new RoomError(403, "Удалить комнату может только её админ");
      q.remove.run(roomId);
    },

    memberIds: (roomId: string) => (q.members.all(roomId) as unknown as { id: string; login: string }[]),

    messages(roomId: string, v: Viewer, after?: number): Message[] {
      access(roomId, v);
      const rows = (after ? q.messagesAfter.all(roomId, after) : q.lastMessages.all(roomId)) as unknown as
        { id: number; user_id: string | null; login: string | null; text: string; created_at: number }[];
      return rows.map((r) => ({ id: r.id, userId: r.user_id, login: r.login, text: r.text, at: r.created_at }));
    },

    post(roomId: string, v: Viewer, text: string, now: number): Message {
      const { member } = access(roomId, v);
      if (!member) throw new RoomError(403, "Писать в чат могут только участники");
      const clean = text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_MESSAGE);
      if (!clean) throw new RoomError(400, "Пустое сообщение");
      const id = Number(q.insertMessage.run(roomId, v.id, clean, now).lastInsertRowid);
      return { id, userId: v.id, login: null, text: clean, at: now };
    },

    deleteMessage(roomId: string, v: Viewer, messageId: number) {
      const { manage } = access(roomId, v);
      const m = q.message.get(messageId, roomId) as { id: number; user_id: string | null } | undefined;
      if (!m) return;
      if (m.user_id !== v.id && !manage) throw new RoomError(403, "Удалять чужие сообщения может только админ комнаты");
      q.deleteMessage.run(messageId);
    },
  };
}
