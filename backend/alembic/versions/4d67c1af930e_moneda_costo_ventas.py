"""Identifica la moneda original de los costos de nuevas ventas.

Revision ID: 4d67c1af930e
Revises: e7a8b9c0d1e2
"""

import sqlalchemy as sa
from alembic import op

revision = "4d67c1af930e"
down_revision = "e7a8b9c0d1e2"
branch_labels = None
depends_on = None

TABLAS = ("detalle_cotizacion", "detalle_pedido", "detalle_venta")


def upgrade() -> None:
    op.add_column("cotizacion", sa.Column("tasas_renglones", sa.JSON(), nullable=True))
    for tabla in TABLAS:
        op.add_column(tabla, sa.Column("costo_moneda_id", sa.BigInteger(), nullable=True))
        op.create_foreign_key(
            f"fk_{tabla}_costo_moneda", tabla, "moneda", ["costo_moneda_id"], ["id"], ondelete="RESTRICT",
        )


def downgrade() -> None:
    for tabla in reversed(TABLAS):
        op.drop_constraint(f"fk_{tabla}_costo_moneda", tabla, type_="foreignkey")
        op.drop_column(tabla, "costo_moneda_id")
    op.drop_column("cotizacion", "tasas_renglones")
