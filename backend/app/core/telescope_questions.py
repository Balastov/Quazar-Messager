"""Контракт сохранённых вопросов ask_user в Open WebUI 0.14."""

from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import BaseModel, Field, StrictInt, ValidationError

from app.core.telescope import pending_tool_calls


class Option(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=240)


class Question(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    header: str = Field(max_length=48)
    question: str = Field(min_length=1, max_length=500)
    options: list[Option] = Field(min_length=2, max_length=3)
    allow_other: bool = False


class Arguments(BaseModel):
    questions: list[Question] = Field(min_length=1, max_length=3)


class Prompt(BaseModel):
    message_id: str
    call_id: str
    questions: list[Question]


class OptionAnswer(BaseModel):
    type: Literal["option"]
    option_index: Annotated[StrictInt, Field(ge=0, le=2)]


class OtherAnswer(BaseModel):
    type: Literal["other"]
    text: str = Field(min_length=1, max_length=2000)


Answer = Annotated[OptionAnswer | OtherAnswer, Field(discriminator="type")]


def pending_question(chain: list[dict]) -> Prompt | None:
    for message in reversed(chain):
        if message.get("role") != "assistant":
            continue
        for item in pending_tool_calls(message):
            if item.get("name") != "ask_user" or item.get("status") not in {"pending", "queued", "requires_approval"}:
                continue
            call_id = item.get("call_id") or item.get("id")
            if not isinstance(call_id, str) or not call_id or len(call_id) > 256:
                continue
            try:
                arguments = Arguments.model_validate_json(item.get("arguments") or "")
            except ValidationError:
                continue
            if len({question.id for question in arguments.questions}) != len(arguments.questions):
                continue
            return Prompt(message_id=message["id"], call_id=call_id, questions=arguments.questions)
    return None


def resolve_answers(prompt: Prompt, answers: dict[str, Answer]) -> dict[str, dict]:
    if answers.keys() != {question.id for question in prompt.questions}:
        raise HTTPException(422, "Ответьте на каждый вопрос из карточки.")
    result = {}
    for question in prompt.questions:
        answer = answers[question.id]
        if isinstance(answer, OptionAnswer) and answer.option_index < len(question.options):
            option = question.options[answer.option_index]
            result[question.id] = {**answer.model_dump(), **option.model_dump()}
        elif isinstance(answer, OtherAnswer) and question.allow_other and answer.text.strip():
            result[question.id] = {"type": "other", "text": answer.text.strip()}
        else:
            raise HTTPException(422, "Выберите доступный вариант ответа.")
    return result
