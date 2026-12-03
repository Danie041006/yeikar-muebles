"""Normaliza renglones históricos con tipo_item='MATERIAL' a 'INSUMO'.

El tipo MATERIAL existió en una versión anterior del dominio; hoy solo se
admiten FABRICADO, REVENTA, INSUMO, REPARACION y SERVICIO. Un renglón viejo
con MATERIAL hacía fallar la serialización de los listados completos
(ResponseValidationError → 500) del mes donde cayera.

El cambio es idempotente y no toca montos ni existencias.

Revision ID: d47c1a2b3e5f
Revises: c36b940e12a7
"""

import sqlalchemy as sa
from alembic import op

revision = "d47c1a2b3e5f"
down_revision = "c36b940e12a7"
branch_labels = None
depends_on = None

_TABLAS = ("detalle_cotizacion", "detalle_pedido", "detalle_venta")


def upgrade() -> None:
    bind = op.get_bind()
    for tabla in _TABLAS:
        bind.execute(
            sa.text(f"UPDATE {tabla} SET tipo_item = 'INSUMO' WHERE tipo_item = 'MATERIAL'")
        )


def downgrade() -> None:
    # Irreversible por diseño: no hay forma de distinguir los renglones que
    # originalmente eran MATERIAL de los que ya eran INSUMO. El valor retirado
    # no debe volver a existir.
    pass
