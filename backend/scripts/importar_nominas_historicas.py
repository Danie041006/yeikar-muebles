"""Carga planillas ya pagadas desde un arreglo JSON. Solo consulta por defecto.

Desde backend/: python -m scripts.importar_nominas_historicas < planillas.json
Agrega --aplicar para guardar el lote completo en una sola transacción.
"""

import argparse
import sys

from pydantic import TypeAdapter
from sqlalchemy import text
from sqlalchemy.orm import Session

import app.main  # noqa: F401 - registra los modelos de todos los módulos
from app.db.session import session_local
from app.modules.nomina.historico import preparar_nomina_historica
from app.modules.nomina.historico_schemas import ImportarNominaHistorica
from app.modules.nomina.model import Nomina
from app.modules.nomina.service import bloquear_creacion_nomina
from app.modules.reports.model import MovimientoCaja


def leer_planillas() -> list[ImportarNominaHistorica]:
    entradas = TypeAdapter(list[ImportarNominaHistorica]).validate_json(sys.stdin.read())
    if not entradas:
        raise ValueError("El lote de planillas está vacío.")
    entradas.sort(key=lambda entrada: entrada.periodo_desde)
    if len({entrada.movimiento_id for entrada in entradas}) != len(entradas):
        raise ValueError("El lote contiene una salida de caja repetida.")
    for anterior, actual in zip(entradas, entradas[1:]):
        if anterior.periodo_hasta >= actual.periodo_desde:
            raise ValueError("El lote contiene períodos solapados.")
    return entradas


def resumen_carga(nomina: Nomina, estado: str) -> str:
    return (
        f"{nomina.periodo_desde} a {nomina.periodo_hasta} · {estado} "
        f"· caja #{nomina.movimiento_caja_historico_id}: {nomina.total_nomina} COP "
        f"· diferencia: {nomina.historico['diferencia']} COP"
    )


def previsualizar(db: Session, entradas: list[ImportarNominaHistorica]) -> list[str]:
    db.execute(text("SET TRANSACTION READ ONLY"))
    nominas = [preparar_nomina_historica(db, entrada) for entrada in entradas]
    return [resumen_carga(nomina, "ya registrada" if nomina.id else "lista para guardar") for nomina in nominas]


def guardar(db: Session, entradas: list[ImportarNominaHistorica]) -> list[str]:
    bloquear_creacion_nomina(db)
    # Mantiene los importes del Libro estables mientras se compara y enlaza.
    db.query(MovimientoCaja.id).filter(
        MovimientoCaja.id.in_([entrada.movimiento_id for entrada in entradas]),
    ).order_by(MovimientoCaja.id).with_for_update(read=True).all()
    nominas = [preparar_nomina_historica(db, entrada) for entrada in entradas]
    nuevas = [nomina for nomina in nominas if nomina.id is None]
    db.add_all(nuevas)
    return [resumen_carga(nomina, "guardada" if nomina in nuevas else "ya registrada") for nomina in nominas]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--aplicar", action="store_true")
    args = parser.parse_args()
    entradas = leer_planillas()
    with session_local.begin() as db:
        resultados = guardar(db, entradas) if args.aplicar else previsualizar(db, entradas)
    print("\n".join(resultados))


if __name__ == "__main__":
    try:
        main()
    except ValueError as exc:
        sys.exit(str(exc))
