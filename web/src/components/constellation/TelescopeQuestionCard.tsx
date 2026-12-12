import { useState } from "react";
import type { TelescopeAnswer, TelescopePrompt } from "../../api/telescope";
import s from "./Constellation.module.css";
import t from "./TelescopeView.module.css";

export default function TelescopeQuestionCard({ prompt, busy, onAnswer }: {
  prompt: TelescopePrompt;
  busy: boolean;
  onAnswer: (answers: Record<string, TelescopeAnswer>) => void;
}) {
  const [answers, setAnswers] = useState<Record<string, TelescopeAnswer>>({});
  const complete = prompt.questions.every(({ id }) => {
    const answer = answers[id];
    return answer?.type === "option" || (answer?.type === "other" && !!answer.text.trim());
  });
  const select = (id: string, answer: TelescopeAnswer) => {
    setAnswers((current) => ({ ...current, [id]: answer }));
  };

  return (
    <form className={t.questionCard} aria-label="Вопрос модели" onSubmit={(event) => {
      event.preventDefault();
      if (!busy && complete) onAnswer(answers);
    }}>
      <h3>Вопрос модели</h3>
      {prompt.questions.map((question) => {
        const answer = answers[question.id];
        const editable = answer?.type === "other";
        return (
          <fieldset className={t.questionField} key={question.id} disabled={busy}>
            <legend>{question.question}</legend>
            {question.options.map((option, index) => (
              <label className={t.questionOption} key={index}>
                <input type="radio" name={`telescope-choice-${question.id}`}
                  checked={answer?.type === "option" && answer.option_index === index}
                  onChange={() => select(question.id, { type: "option", option_index: index })} />
                <span>{option.label}<small>{option.description}</small></span>
              </label>
            ))}
            {question.allow_other && (
              <label className={t.questionOption}>
                <input type="radio" name={`telescope-choice-${question.id}`} checked={editable}
                  onChange={() => select(question.id, { type: "other", text: "" })} />
                Свой вариант
              </label>
            )}
            {editable && <input className={t.otherAnswer} value={answer.text} maxLength={2000}
              aria-label={`Свой вариант: ${question.question}`}
              onChange={(event) => select(question.id, { type: "other", text: event.target.value })} />}
          </fieldset>
        );
      })}
      <button type="submit" className={s.primary} disabled={busy || !complete}>Продолжить ответ</button>
    </form>
  );
}
