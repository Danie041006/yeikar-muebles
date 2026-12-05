"""Jerarquía de categorías de inventario para el cierre de reventa.

Crea:
  PRODUCTO
  ├── COLCHONES
  ├── ELECTRODOMÉSTICOS → TELEVISORES, LAVADORAS, NEVERAS, CONGELADORES,
  │                       COCINAS, VENTILADORES, OTROS ELECTRODOMÉSTICOS
  └── PLÁSTICOS (existente) → PLÁSTICOS HOGAR / PLÁSTICOS DURARESINA

Clasifica los productos de reventa existentes por nombre. Lo que no se puede
clasificar con seguridad queda SIN CATEGORÍA (el cierre lo muestra aparte para
revisarlo; no se inventa una categoría).

Revision ID: e58d2c9a7b10
Revises: d47c1a2b3e5f
"""

import sqlalchemy as sa
from alembic import op

revision = "e58d2c9a7b10"
down_revision = "d47c1a2b3e5f"
branch_labels = None
depends_on = None

_CREADAS = (
    "COLCHONES",
    "ELECTRODOMÉSTICOS",
    "TELEVISORES",
    "LAVADORAS",
    "NEVERAS",
    "CONGELADORES",
    "COCINAS",
    "VENTILADORES",
    "OTROS ELECTRODOMÉSTICOS",
)


def _categoria(bind, nombre: str, *, parent_id=None, orden: int = 0) -> int:
    """Devuelve el id de la categoría PRODUCTO, creándola si no existe."""
    row = bind.execute(
        sa.text(
            "SELECT id FROM categoria_inventario "
            "WHERE upper(nombre) = upper(:nombre) AND tipo = 'PRODUCTO' LIMIT 1"
        ),
        {"nombre": nombre},
    ).fetchone()
    if row:
        categoria_id = int(row[0])
        bind.execute(
            sa.text(
                "UPDATE categoria_inventario SET parent_id = :parent, orden = :orden "
                "WHERE id = :id"
            ),
            {"parent": parent_id, "orden": orden, "id": categoria_id},
        )
        return categoria_id
    row = bind.execute(
        sa.text(
            "INSERT INTO categoria_inventario (nombre, tipo, parent_id, orden, activo) "
            "VALUES (:nombre, 'PRODUCTO', :parent, :orden, true) RETURNING id"
        ),
        {"nombre": nombre, "parent": parent_id, "orden": orden},
    ).fetchone()
    return int(row[0])


def upgrade() -> None:
    op.add_column("categoria_inventario", sa.Column("parent_id", sa.BigInteger(), nullable=True))
    op.create_index(
        "ix_categoria_inventario_parent_id", "categoria_inventario", ["parent_id"], unique=False
    )
    op.create_foreign_key(
        "fk_categoria_inventario_parent",
        "categoria_inventario",
        "categoria_inventario",
        ["parent_id"],
        ["id"],
        ondelete="SET NULL",
    )

    bind = op.get_bind()
    colchones = _categoria(bind, "COLCHONES", orden=10)
    electro = _categoria(bind, "ELECTRODOMÉSTICOS", orden=20)
    plasticos = _categoria(bind, "PLÁSTICOS", orden=30)
    subcategorias = [
        ("TELEVISORES", 1),
        ("LAVADORAS", 2),
        ("NEVERAS", 3),
        ("CONGELADORES", 4),
        ("COCINAS", 5),
        ("VENTILADORES", 6),
        ("OTROS ELECTRODOMÉSTICOS", 7),
    ]
    ids = {"COLCHONES": colchones, "ELECTRODOMÉSTICOS": electro, "PLÁSTICOS": plasticos}
    for nombre, orden in subcategorias:
        ids[nombre] = _categoria(bind, nombre, parent_id=electro, orden=orden)

    # Las líneas de plástico existentes pasan a colgar del rubro PLÁSTICOS.
    bind.execute(
        sa.text(
            "UPDATE categoria_inventario SET parent_id = :plasticos "
            "WHERE tipo = 'PRODUCTO' AND upper(nombre) LIKE 'PLÁSTICOS %' AND id <> :plasticos"
        ),
        {"plasticos": plasticos},
    )

    # ── Clasificación de productos existentes (solo los que están sin categoría) ──
    # Nunca se pisa una categoría ya elegida a mano ni la de los plásticos.
    bind.execute(
        sa.text(
            "UPDATE producto SET categoria_inventario_id = :cat "
            "WHERE es_reventa = true AND categoria_inventario_id IS NULL "
            "AND (es_colchon = true OR upper(coalesce(nombre, '')) LIKE '%COLCHON%')"
        ),
        {"cat": colchones},
    )

    def clasificar(categoria: str, patrones: list[str]) -> None:
        condiciones = " OR ".join(
            f"upper(coalesce(nombre, '')) LIKE :p{i}" for i in range(len(patrones))
        )
        parametros = {f"p{i}": patron for i, patron in enumerate(patrones)}
        parametros["cat"] = categoria
        bind.execute(
            sa.text(
                "UPDATE producto SET categoria_inventario_id = :cat "
                "WHERE es_reventa = true AND categoria_inventario_id IS NULL "
                f"AND ({condiciones})"
            ),
            parametros,
        )

    clasificar(ids["NEVERAS"], ["%NEVERA%", "%REFRIGERADOR%"])
    clasificar(ids["LAVADORAS"], ["%LAVADORA%"])
    clasificar(ids["CONGELADORES"], ["%CONGEL%"])
    clasificar(ids["COCINAS"], ["%COCINA%", "%TOPE A GAS%", "%HORNILLA%"])
    clasificar(ids["VENTILADORES"], ["%VENTILADOR%"])
    clasificar(ids["TELEVISORES"], ["%TELEVISOR%"])
    clasificar(
        ids["OTROS ELECTRODOMÉSTICOS"],
        [
            "%AIRE%",
            "%SANDWICHERA%",
            "%HORNO%",
            "%MICROONDA%",
            "%LICUADORA%",
            "%BATIDORA%",
            "%CAFETERA%",
            "%PLANCHA%",
            "%TOSTADORA%",
            "%FREIDORA%",
            "%ASPIRADORA%",
            "%KIT CONNG%",
        ],
    )


def downgrade() -> None:
    bind = op.get_bind()
    nombres = ", ".join(f"'{nombre}'" for nombre in _CREADAS)
    # Se deshacen las asignaciones a las categorías creadas por esta migración.
    bind.execute(sa.text(
        f"UPDATE producto SET categoria_inventario_id = NULL "
        f"WHERE categoria_inventario_id IN ("
        f"SELECT id FROM categoria_inventario WHERE tipo = 'PRODUCTO' AND upper(nombre) IN ({nombres})"
        f")"
    ))
    bind.execute(sa.text(
        "UPDATE categoria_inventario SET parent_id = NULL "
        "WHERE tipo = 'PRODUCTO' AND upper(nombre) LIKE 'PLÁSTICOS %'"
    ))
    # Hijos primero, luego las raíces creadas. PLÁSTICOS se conserva.
    bind.execute(sa.text(
        f"DELETE FROM categoria_inventario WHERE tipo = 'PRODUCTO' AND upper(nombre) IN ({nombres})"
    ))
    op.drop_constraint("fk_categoria_inventario_parent", "categoria_inventario", type_="foreignkey")
    op.drop_index("ix_categoria_inventario_parent_id", table_name="categoria_inventario")
    op.drop_column("categoria_inventario", "parent_id")
