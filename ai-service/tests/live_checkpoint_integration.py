"""Live MongoDB checkpoint persistence/restart checks with a mocked model."""
import asyncio
import json
import os
import subprocess
import sys
import uuid

from langchain_core.messages import AIMessage, HumanMessage

from app.agent.conversations import (
    ConversationManager,
    ConversationNotFoundError,
    open_checkpointer,
    owner_scoped_thread_id,
)
from app.agent.graph import build_graph
from app.config.settings import get_settings


class CheckpointTestModel:
    def bind_tools(self, _tools):
        return self

    async def ainvoke(self, messages):
        human_messages = [message for message in messages if isinstance(message, HumanMessage)]
        text = "\n".join(str(message.content) for message in human_messages)
        if len(human_messages) > 1 and "checkpoint-restart-sentinel" in text:
            return AIMessage(content="Recovered checkpoint-restart-sentinel")
        return AIMessage(content="Checkpoint turn stored")


def _manager(checkpointer):
    return ConversationManager(build_graph(CheckpointTestModel(), checkpointer=checkpointer), checkpointer)


async def _resume(owner: str, conversation_id: str) -> None:
    settings = get_settings()
    with open_checkpointer(settings) as checkpointer:
        manager = _manager(checkpointer)
        recovered = await manager.turn(
            authenticated_owner_id=owner,
            conversation_id=conversation_id,
            text="Confirm checkpoint-restart-sentinel is still in this conversation.",
        )
        assert "Recovered checkpoint-restart-sentinel" in recovered.response
        assert len([message for message in recovered.messages if isinstance(message, HumanMessage)]) == 2


async def _cleanup_tagged_threads() -> int:
    """Remove only leftovers whose persisted owner uses this test's unique prefix."""
    settings = get_settings()
    removed = 0
    with open_checkpointer(settings) as checkpointer:
        collection = checkpointer.client[settings.agent_checkpoint_db_name]["agent_checkpoints"]
        thread_ids = collection.distinct("thread_id")
        for thread_id in thread_ids:
            checkpoint = await checkpointer.aget_tuple({"configurable": {"thread_id": thread_id}})
            owner_id = (checkpoint.checkpoint.get("channel_values", {}).get("owner_id")
                        if checkpoint is not None else None)
            if isinstance(owner_id, str) and owner_id.startswith("checkpoint-integration-"):
                await checkpointer.adelete_thread(thread_id)
                removed += 1
    return removed


async def _run() -> dict:
    settings = get_settings()
    if settings.agent_checkpoint_mongodb_uri is None:
        raise RuntimeError("AGENT_CHECKPOINT_MONGODB_URI is not configured; refusing an in-memory run.")

    owner = f"checkpoint-integration-{uuid.uuid4()}"
    with open_checkpointer(settings) as checkpointer:
        manager = _manager(checkpointer)
        first = await manager.turn(
            authenticated_owner_id=owner,
            text=("Persist checkpoint-restart-sentinel. Authorization: Bearer "
                  "persisted-bearer-secret-abcdef0123456789 api_key=sk-or-v1-"
                  "persisted-api-secret-abcdef0123456789"),
        )
        conversation_id = first.conversation_id
        thread_id = owner_scoped_thread_id(owner, conversation_id)
        assert first.response == "Checkpoint turn stored"

        foreign = ConversationManager(manager.graph, checkpointer)
        try:
            await foreign.turn(
                authenticated_owner_id=f"other-owner-{uuid.uuid4()}",
                conversation_id=conversation_id,
                text="This must not load the original conversation.",
            )
        except ConversationNotFoundError:
            pass
        else:
            raise AssertionError("Another owner unexpectedly accessed this conversation")

        database = checkpointer.client[settings.agent_checkpoint_db_name]
        persisted = list(database["agent_checkpoints"].find({"thread_id": thread_id}))
        writes = list(database["agent_checkpoint_writes"].find({"thread_id": thread_id}))
        if not persisted:
            raise AssertionError("No MongoDB checkpoint document was persisted")
        raw_persisted = repr(persisted + writes)
        for secret in (
            "persisted-bearer-secret-abcdef0123456789",
            "persisted-api-secret-abcdef0123456789",
            "sk-or-v1-persisted-api-secret-abcdef0123456789",
        ):
            assert secret not in raw_persisted, f"Sensitive test marker was persisted: {secret[:8]}"

    # The original saver/client is closed before a fresh Python process opens the URI.
    try:
        child = subprocess.run(
            [sys.executable, "-m", "tests.live_checkpoint_integration", "--resume", owner, conversation_id],
            cwd=os.getcwd(), capture_output=True, text=True, timeout=90,
        )
        if child.returncode != 0:
            raise RuntimeError(f"Restart recovery subprocess failed: {child.stderr[-1200:]}")

        # A new connection resets only this UUID/thread and confirms its records are gone.
        with open_checkpointer(settings) as checkpointer:
            manager = _manager(checkpointer)
            await manager.reset(authenticated_owner_id=owner, conversation_id=conversation_id)
            remaining = checkpointer.client[settings.agent_checkpoint_db_name]["agent_checkpoints"].count_documents(
                {"thread_id": thread_id}
            )
            assert remaining == 0, f"Reset left {remaining} checkpoint document(s)"
            remaining_writes = checkpointer.client[settings.agent_checkpoint_db_name][
                "agent_checkpoint_writes"
            ].count_documents({"thread_id": thread_id})
            assert remaining_writes == 0, f"Reset left {remaining_writes} pending write document(s)"
    finally:
        # Exact-thread cleanup is safe to repeat if reset already succeeded.
        with open_checkpointer(settings) as cleanup_checkpointer:
            await cleanup_checkpointer.adelete_thread(thread_id)

    return {
        "backend": "MongoDBSaver",
        "restart_recovery": "passed in a fresh Python subprocess",
        "owner_isolation": "passed",
        "reset": "passed; only this run's thread deleted",
        "persisted_checkpoint_documents_before_reset": len(persisted),
        "persisted_pending_write_documents_before_reset": len(writes),
        "bearer_and_api_key_markers_absent": True,
        "eval_accounts_created": 0,
        "llm_calls": 0,
    }


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--resume":
        asyncio.run(_resume(sys.argv[2], sys.argv[3]))
    elif len(sys.argv) == 2 and sys.argv[1] == "--cleanup-tagged-test-threads":
        print(f"tagged_test_threads_removed={asyncio.run(_cleanup_tagged_threads())}")
    else:
        print(json.dumps(asyncio.run(_run()), indent=2))
