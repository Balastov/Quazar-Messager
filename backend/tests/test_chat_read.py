"""POST /chats/{id}/read — «Прочитано» из уведомления на телефоне."""
from unittest import mock

from sqlalchemy import select

from app.api import chats as chats_api
from app.api import messages as api
from app.api.chats import MarkRead
from app.models.chat import Chat, ChatMember
from app.models.message import Message
from app.schemas.message import SendMessage
from app.ws import router as ws
from tests.stars_base import StarsTestBase


class ChatReadTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        patcher = mock.patch.object(ws, "AsyncSessionLocal", self.Session)
        patcher.start(); self.addCleanup(patcher.stop)
        async with self.Session() as db:
            self.group = Chat(type="group", name="Group")
            self.direct = Chat(type="direct")
            db.add_all([self.group, self.direct]); await db.flush()
            for name in ["alice", "bob", "carol"]:
                db.add(ChatMember(chat_id=self.group.id, user_id=self.users[name].id, role="member"))
            for name in ["alice", "bob"]:
                db.add(ChatMember(chat_id=self.direct.id, user_id=self.users[name].id))
            await db.commit()

    async def send(self, chat, user="alice", text="hi"):
        return await self.call(api.send_message, chat.id,
                               SendMessage(payload="ENC2:x" if chat is self.direct else text), user=user)

    async def statuses(self, *messages):
        async with self.Session() as db:
            rows = dict((await db.execute(select(Message.id, Message.status).where(
                Message.id.in_([m.id for m in messages])))).all())
        return [rows[m.id] for m in messages]

    async def test_direct_chat_is_read_up_to_the_notified_message(self):
        first, second, later = [await self.send(self.direct) for _ in range(3)]
        mine = await self.send(self.direct, user="bob")
        self.events.clear()
        await self.call(chats_api.mark_chat_read, self.direct.id, MarkRead(up_to_message_id=second.id), user="bob")
        self.assertEqual(await self.statuses(first, second, later, mine), ["read", "read", "sent", "sent"])
        seen = {e["message_id"] for uid, e in self.events if e["type"] == "message_status" and uid == self.users["alice"].id}
        self.assertEqual(seen, {first.id, second.id})
        # Без отметки — всё, что есть.
        await self.call(chats_api.mark_chat_read, self.direct.id, MarkRead(), user="bob")
        self.assertEqual((await self.statuses(later))[0], "read")

    async def test_group_moves_my_read_mark(self):
        message = await self.send(self.group)
        await self.call(chats_api.mark_chat_read, self.group.id, MarkRead(up_to_message_id=message.id), user="bob")
        async with self.Session() as db:
            marks = dict((await db.execute(select(ChatMember.user_id, ChatMember.last_read_at).where(
                ChatMember.chat_id == self.group.id))).all())
        self.assertEqual(marks[self.users["bob"].id], message.created_at)
        self.assertLess(marks[self.users["carol"].id], message.created_at)

    async def test_strangers_and_foreign_messages_are_refused(self):
        message = await self.send(self.group)
        await self.expect_error(403, chats_api.mark_chat_read, self.direct.id, MarkRead(), user="carol")
        await self.expect_error(404, chats_api.mark_chat_read, self.direct.id, MarkRead(up_to_message_id=message.id), user="bob")
