from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.memory import InMemorySaver

from app.agent import conversations
from app.config.settings import Settings


class FakeThreadSaver:
    def __init__(self, owner_id):
        self.owner_id = owner_id
        self.deleted = []

    async def aget_tuple(self, _config):
        return SimpleNamespace(checkpoint={"channel_values": {"owner_id": self.owner_id}})

    async def adelete_thread(self, thread_id):
        self.deleted.append(thread_id)


class FakeThreadGraph:
    def __init__(self, tasks=()):
        self.tasks = tasks

    async def aget_state(self, _config):
        return SimpleNamespace(tasks=self.tasks)


def test_configured_mongodb_failure_is_not_replaced_with_memory(monkeypatch):
    settings = Settings(agent_checkpoint_mongodb_uri="mongodb://checkpoint.invalid/db")

    @contextmanager
    def fail_to_open(*_args, **_kwargs):
        raise PermissionError("checkpoint database permission denied")
        yield  # pragma: no cover

    monkeypatch.setattr(conversations.MongoDBSaver, "from_conn_string", fail_to_open)

    with pytest.raises(PermissionError, match="permission denied"):
        with conversations.open_checkpointer(settings):
            pytest.fail("Configured MongoDB failure must not fall back to InMemorySaver")


def test_unconfigured_local_storage_remains_explicit_in_memory(caplog):
    with conversations.open_checkpointer(Settings(_env_file=None)) as checkpointer:
        assert isinstance(checkpointer, InMemorySaver)
    assert "process-local" in caplog.text


def test_mongodb_saver_context_closes_client_on_exit(monkeypatch):
    events = []

    class FakeClient:
        def close(self):
            events.append("closed")

    class FakeSaver:
        def __init__(self, client, *_args, **_kwargs):
            self.client = client
            events.append("opened")

    @contextmanager
    def fake_from_conn_string(*_args, **_kwargs):
        client = FakeClient()
        try:
            yield FakeSaver(client)
        finally:
            client.close()

    monkeypatch.setattr(conversations.MongoDBSaver, "from_conn_string", fake_from_conn_string)
    settings = Settings(agent_checkpoint_mongodb_uri="mongodb://checkpoint.invalid/db")

    with conversations.open_checkpointer(settings) as checkpointer:
        assert isinstance(checkpointer, FakeSaver)
        assert events == ["opened"]
    assert events == ["opened", "closed"]


def test_expiration_deletes_only_inactive_owner_scoped_threads():
    owner_id, conversation_id = "alice", "4df1c680-0f39-4ca0-9a80-933fa7c88841"
    saver = FakeThreadSaver(owner_id)
    manager = conversations.ConversationManager(FakeThreadGraph(), saver, retention_hours=24)
    thread_id = conversations.owner_scoped_thread_id(owner_id, conversation_id)
    manager._activity_memory[thread_id] = {
        "thread_id": thread_id, "owner_id": owner_id, "conversation_id": conversation_id,
        "last_activity_at": datetime.now(timezone.utc) - timedelta(hours=25),
        "active_count": 0, "approval_pending": False,
    }

    deleted = __import__("asyncio").run(manager.expire_inactive())
    assert deleted == 1
    assert saver.deleted == [thread_id]
    assert thread_id not in manager._activity_memory


def test_expiration_preserves_active_pending_and_cross_owner_threads():
    old = datetime.now(timezone.utc) - timedelta(hours=25)
    active_manager = conversations.ConversationManager(FakeThreadGraph(), FakeThreadSaver("alice"))
    pending_manager = conversations.ConversationManager(FakeThreadGraph(), FakeThreadSaver("alice"))
    foreign_manager = conversations.ConversationManager(FakeThreadGraph(), FakeThreadSaver("bob"))
    records = []
    for manager, conversation_id, active, approval in (
        (active_manager, "4df1c680-0f39-4ca0-9a80-933fa7c88842", 1, False),
        (pending_manager, "4df1c680-0f39-4ca0-9a80-933fa7c88843", 0, True),
        (foreign_manager, "4df1c680-0f39-4ca0-9a80-933fa7c88844", 0, False),
    ):
        thread_id = conversations.owner_scoped_thread_id("alice", conversation_id)
        manager._activity_memory[thread_id] = {
            "thread_id": thread_id, "owner_id": "alice", "conversation_id": conversation_id,
            "last_activity_at": old, "active_count": active, "approval_pending": approval,
        }
        records.append((manager, thread_id))

    for manager, _thread_id in records:
        assert __import__("asyncio").run(manager.expire_inactive()) == 0
    assert all(not manager.checkpointer.deleted for manager, _thread_id in records)
    assert all(thread_id in manager._activity_memory for manager, thread_id in records)
