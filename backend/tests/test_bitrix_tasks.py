import json
from unittest import mock
from uuid import uuid4

import httpx
from fastapi import Response
from sqlalchemy import select

from app.api import meeting_recaps, star_bitrix_tasks, star_tasks
from app.core import bitrix_tasks
from app.models.star_bitrix_tasks import StarBitrixTasks
from tests.stars_base import StarsTestBase


PORTAL = "https://example.bitrix24.ru"
WEBHOOK = PORTAL + "/rest/99/fake-secret-webhook/"


class BitrixTasksTest(StarsTestBase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.star = await self.star_with_roles("work")
        self.room = next(channel for channel in self.star.channels if channel.room_kind == "meeting")
        self.settings = star_bitrix_tasks.SettingsIn(
            portal=PORTAL, project_url=PORTAL + "/workgroups/group/45/tasks/",
            responsible_url=PORTAL + "/company/personal/user/17/", webhook=WEBHOOK,
            enabled=True, revision=0,
        )

    async def configure(self, body=None):
        return await self.call(star_bitrix_tasks.save_settings, self.star.id, body or self.settings,
                               user="owner", response=Response())

    async def create_from_recap(self):
        recap_id, action_id = str(uuid4()), uuid4()
        body = meeting_recaps.SaveRecap(version=0, title="Планёрка", actions=[
            meeting_recaps.RecapAction(id=action_id, title="Уточнить сроки", due_on="2027-01-03"),
        ])
        await self.call(meeting_recaps.save_recap, self.star.id, recap_id, body, user="owner", room_id=self.room.id)
        params = (self.star.id, recap_id, action_id, meeting_recaps.RecapVersion(version=1))
        created = await self.call(meeting_recaps.create_recap_task, *params, user="owner", room_id=self.room.id)
        repeated = await self.call(meeting_recaps.create_recap_task, *params, user="owner", room_id=self.room.id)
        self.assertEqual(created.actions[0]["task_id"], repeated.actions[0]["task_id"])
        return created.actions[0]["task_id"]

    async def test_config_requires_same_portal_and_keeps_secret_private(self):
        await self.expect_error(403, star_bitrix_tasks.save_settings, self.star.id, self.settings,
                                user="alice", response=Response())
        await self.expect_error(422, star_bitrix_tasks.save_settings, self.star.id, self.settings.model_copy(
            update={"project_url": "https://another.bitrix24.ru/workgroups/group/45/"}),
            user="owner", response=Response())
        await self.expect_error(422, star_bitrix_tasks.save_settings, self.star.id, self.settings.model_copy(
            update={"webhook": None}), user="owner", response=Response())
        settings = await self.configure()
        self.assertTrue(settings.enabled and settings.webhook_saved)
        self.assertEqual(settings.project_url, PORTAL + "/workgroups/group/45/")
        self.assertNotIn("fake-secret", settings.model_dump_json())
        async with self.Session() as db:
            encrypted = await db.scalar(select(StarBitrixTasks.webhook).where(StarBitrixTasks.star_id == self.star.id))
            self.assertNotIn("fake-secret", encrypted)

    async def test_only_new_recap_tasks_are_sent_once_and_link_is_returned(self):
        await self.configure()
        manual = await self.call(star_tasks.create_task, self.star.id, star_tasks.CreateTask(title="Вручную"), user="owner")
        self.assertIsNone(manual.bitrix_status)
        task_id = await self.create_from_recap()
        queued = await self.call(star_tasks.get_task, self.star.id, task_id, user="alice")
        self.assertEqual(queued.bitrix_status, "queued")
        requests = []

        def fake(request):
            requests.append(request)
            return httpx.Response(200, json={"result": {"task": {"id": "123"}}})

        original_send = bitrix_tasks.send

        async def send_with_fake_transport(delivery):
            return await original_send(delivery, httpx.MockTransport(fake))

        with mock.patch.object(bitrix_tasks, "_assert_public", new_callable=mock.AsyncMock), mock.patch.object(
            bitrix_tasks, "send", side_effect=send_with_fake_transport,
        ):
            self.assertTrue(await bitrix_tasks.run_once(self.Session))
            self.assertFalse(await bitrix_tasks.run_once(self.Session))
        self.assertEqual(len(requests), 1)
        self.assertEqual(str(requests[0].url), WEBHOOK + "tasks.task.add")
        fields = json.loads(requests[0].content)["fields"]
        self.assertEqual(fields["TITLE"], "Уточнить сроки")
        self.assertEqual(fields["RESPONSIBLE_ID"], 17)
        self.assertEqual(fields["GROUP_ID"], 45)
        self.assertEqual(fields["XML_ID"], "quazar:" + task_id)
        self.assertTrue(fields["DEADLINE"].startswith("2027-01-03T23:59:59"))
        sent = await self.call(star_tasks.get_task, self.star.id, task_id, user="alice")
        self.assertEqual(sent.bitrix_status, "sent")
        self.assertEqual(sent.bitrix_url, PORTAL + "/company/personal/user/17/tasks/task/view/123/")

    async def test_turning_off_cancels_queued_exports_and_errors_keep_the_local_task(self):
        await self.configure()
        cancelled_id = await self.create_from_recap()
        disabled = await self.configure(self.settings.model_copy(update={"revision": 1, "enabled": False, "webhook": None}))
        with mock.patch.object(bitrix_tasks, "send", new_callable=mock.AsyncMock) as send:
            self.assertTrue(await bitrix_tasks.run_once(self.Session))
            send.assert_not_awaited()
        cancelled = await self.call(star_tasks.get_task, self.star.id, cancelled_id, user="alice")
        self.assertIsNone(cancelled.bitrix_status)
        await self.configure(self.settings.model_copy(update={"revision": disabled.revision, "webhook": None}))
        failed_id = await self.create_from_recap()
        with mock.patch.object(bitrix_tasks, "send", side_effect=bitrix_tasks.DeliveryError("Б24 отклонил запрос.")) as send:
            self.assertTrue(await bitrix_tasks.run_once(self.Session))
            self.assertFalse(await bitrix_tasks.run_once(self.Session))
            send.assert_awaited_once()
        failed = await self.call(star_tasks.get_task, self.star.id, failed_id, user="alice")
        self.assertEqual(failed.bitrix_status, "failed")
        self.assertIsNone(failed.bitrix_url)
        self.assertEqual(failed.title, "Уточнить сроки")


class ServerBitrixTasksTest(BitrixTasksTest):
    """Общие правила из .env: проект, исполнитель и теги одинаковые для всех рабочих Звёзд."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        for name, value in {"BITRIX24_TASKS_WEBHOOK": WEBHOOK, "BITRIX24_TASKS_PROJECT_ID": 867,
                            "BITRIX24_TASKS_RESPONSIBLE_ID": 5287,
                            "BITRIX24_TASKS_TAGS": "Quazar, Поручение,Quazar"}.items():
            patcher = mock.patch.object(bitrix_tasks.settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    async def deliver(self):
        requests = []

        def fake(request):
            requests.append(request)
            return httpx.Response(200, json={"result": {"task": {"id": "321"}}})

        original_send = bitrix_tasks.send

        async def send_with_fake_transport(delivery):
            return await original_send(delivery, httpx.MockTransport(fake))

        with mock.patch.object(bitrix_tasks, "_assert_public", new_callable=mock.AsyncMock), mock.patch.object(
            bitrix_tasks, "send", side_effect=send_with_fake_transport,
        ):
            while await bitrix_tasks.run_once(self.Session):
                pass
        return requests

    async def test_server_rules_without_star_settings(self):
        task_id = await self.create_from_recap()
        requests = await self.deliver()
        self.assertEqual(len(requests), 1)
        self.assertEqual(str(requests[0].url), WEBHOOK + "tasks.task.add")
        fields = json.loads(requests[0].content)["fields"]
        self.assertEqual(fields["TITLE"], "Уточнить сроки")
        self.assertEqual(fields["GROUP_ID"], 867)
        self.assertEqual(fields["RESPONSIBLE_ID"], 5287)
        self.assertEqual(fields["TAGS"], ["Quazar", "Поручение"])
        self.assertTrue(fields["DEADLINE"].startswith("2027-01-03T23:59:59"))
        sent = await self.call(star_tasks.get_task, self.star.id, task_id, user="alice")
        self.assertEqual(sent.bitrix_status, "sent")
        self.assertEqual(sent.bitrix_url, PORTAL + "/company/personal/user/5287/tasks/task/view/321/")

    async def test_publishing_a_recap_sends_its_actions_and_logs_without_the_webhook(self):
        recap_id = str(uuid4())
        satellite = next(channel for channel in self.star.channels if channel.kind == "satellite")
        body = meeting_recaps.SaveRecap(version=0, title="Планёрка", actions=[
            meeting_recaps.RecapAction(id=uuid4(), title="Уточнить сроки", assignee_id=self.users["alice"].id),
        ])
        await self.call(meeting_recaps.save_recap, self.star.id, recap_id, body, user="owner", room_id=self.room.id)
        with self.assertLogs(bitrix_tasks.log, "WARNING") as logs:
            published = await self.call(meeting_recaps.publish_recap, self.star.id, recap_id, meeting_recaps.PublishRecap(
                version=1, channel_id=satellite.id), user="owner", room_id=self.room.id)
            requests = await self.deliver()
        self.assertEqual(len(requests), 1)
        task_id = published.actions[0]["task_id"]
        sent = await self.call(star_tasks.get_task, self.star.id, task_id, user="alice")
        self.assertEqual(sent.bitrix_status, "sent")
        view = await self.call(meeting_recaps.get_recap, self.star.id, recap_id, user="alice", room_id=self.room.id)
        self.assertEqual(view.task_bitrix[task_id].status, "sent")
        self.assertEqual(view.task_bitrix[task_id].url, PORTAL + "/company/personal/user/5287/tasks/task/view/321/")
        output = "\n".join(logs.output)
        self.assertIn(f"Bitrix24 task {task_id} queued", output)
        self.assertIn(f"Bitrix24 task {task_id} sent", output)
        self.assertNotIn("fake-secret", output)

    async def test_star_settings_win_and_still_get_tags(self):
        await self.configure()
        await self.create_from_recap()
        fields = json.loads((await self.deliver())[0].content)["fields"]
        self.assertEqual((fields["GROUP_ID"], fields["RESPONSIBLE_ID"]), (45, 17))
        self.assertEqual(fields["TAGS"], ["Quazar", "Поручение"])

    async def test_removed_webhook_cancels_queue_and_bad_url_is_ignored(self):
        task_id = await self.create_from_recap()
        with mock.patch.object(bitrix_tasks.settings, "BITRIX24_TASKS_WEBHOOK", ""):
            self.assertEqual(await self.deliver(), [])
        self.assertIsNone((await self.call(star_tasks.get_task, self.star.id, task_id, user="alice")).bitrix_status)
        with mock.patch.object(bitrix_tasks.settings, "BITRIX24_TASKS_WEBHOOK", "https://evil.example.com/rest/1/abcdefgh/"):
            self.assertIsNone(bitrix_tasks.server_config())
