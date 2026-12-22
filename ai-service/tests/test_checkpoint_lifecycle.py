from contextlib import contextmanager

import pytest
from langgraph.checkpoint.memory import InMemorySaver

from app.agent import conversations
from app.config.settings import Settings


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
