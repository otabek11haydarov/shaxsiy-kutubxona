from __future__ import annotations

import asyncio
from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from app.core.config import get_settings
from app.core.database import Base
import app.models.catalog  # noqa: F401 - register Stage 1 ORM models on Base.metadata
import app.models.user_shelf  # noqa: F401 - register Stage 2 ORM models on Base.metadata
import app.models.observability  # noqa: F401 - register Stage 3 ORM models on Base.metadata
import app.models.reels  # noqa: F401 - register Reels Studio ORM models on Base.metadata
import app.models.ai_plan  # noqa: F401 - register Stage 4 AI Reading Plan ORM models on Base.metadata
import app.models.ai_chat  # noqa: F401 - register Stage 5 AI Book Chat ORM models on Base.metadata

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

target_metadata = Base.metadata


def get_database_url() -> str:
    settings = get_settings()
    if not settings.has_database_config:
        raise RuntimeError(
            "DATABASE_URL is missing in backend/.env. Set DATABASE_URL before running Alembic."
        )
    return settings.async_database_url


def run_migrations_offline() -> None:
    url = get_database_url()
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = get_database_url()

    connectable = async_engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
        connect_args={"statement_cache_size": 0},
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
