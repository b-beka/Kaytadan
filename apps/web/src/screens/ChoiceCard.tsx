import { useState } from "react";
import { formatInterval, preview, shuffle, wrongList, type Card, type Grade } from "@kaytadan/core";
import { useUi } from "../lib/ui";
import { testAnswer } from "../lib/weak";
import { Question } from "../components/Quiz";
import { SourceButton } from "../components/Source";
import { IconEdit } from "../components/Icons";

interface Props {
  card: Card;
  stateLabel: string;
  onAnswer: (g: Grade) => void;
  onEdit: () => void;
  onSource: () => void;
  /** a repeat outside the schedule: no "next in …" times */
  free?: boolean;
}

/** Study a test question the way it is asked at the exam: by choosing an option. The grade follows from the answer. */
export function ChoiceCard({ card, stateLabel, onAnswer, onEdit, onSource, free }: Props) {
  const { prefs, haptic } = useUi();
  const right = card.translation!.trim();
  const [options] = useState(() => shuffle([right, ...wrongList(card.wrong)]));
  const [chosen, setChosen] = useState<number | null>(null);
  const ok = chosen !== null && options[chosen] === right;
  const grade: Grade = ok ? 2 : 0;
  const choose = (k: number) => {
    setChosen(k);
    haptic(options[k] === right ? 8 : 16);
    testAnswer(card.id, options[k] === right);
  };
  return (
    <div className="choice-card">
      <div className="face-top">
        <span className="state"><i className={`dot ${card.state}`} />{stateLabel}</span>
        <button className="icon-btn" onClick={onEdit} aria-label="Изменить вопрос" title="Изменить"><IconEdit /></button>
      </div>
      <Question q={card.word} options={options} answer={options.indexOf(right)} chosen={chosen} onChoose={choose} />
      {chosen !== null && (
        <>
          {(card.example || card.note) && <p className="note" style={{ margin: 0 }}>{card.example || card.note}</p>}
          <SourceButton card={card} onClick={onSource} />
          <button className="btn primary" autoFocus onClick={() => onAnswer(grade)}>
            Дальше{!free && <small className="num">снова через {formatInterval(preview(card, Date.now(), prefs.algorithm)[grade])}</small>}
          </button>
        </>
      )}
    </div>
  );
}
