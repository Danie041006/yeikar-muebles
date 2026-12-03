"""Agrega la captura de nómina histórica y su referencia al Libro de caja.

Revision ID: c36b940e12a7
Revises: 4d67c1af930e
"""

import sqlalchemy as sa
from alembic import op

revision = "c36b940e12a7"
down_revision = "4d67c1af930e"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("nomina", sa.Column("historico", sa.JSON(), nullable=True))
    op.add_column("nomina", sa.Column("movimiento_caja_historico_id", sa.BigInteger(), nullable=True))
    op.create_foreign_key(
        "fk_nomina_caja_historica", "nomina", "movimiento_caja",
        ["movimiento_caja_historico_id"], ["id"], ondelete="SET NULL",
    )
    op.create_unique_constraint(
        "nomina_movimiento_caja_historico_id_key", "nomina", ["movimiento_caja_historico_id"],
    )


def downgrade() -> None:
    op.drop_constraint("nomina_movimiento_caja_historico_id_key", "nomina", type_="unique")
    op.drop_constraint("fk_nomina_caja_historica", "nomina", type_="foreignkey")
    op.drop_column("nomina", "movimiento_caja_historico_id")
    op.drop_column("nomina", "historico")
