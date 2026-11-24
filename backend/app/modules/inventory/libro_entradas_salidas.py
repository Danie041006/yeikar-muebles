"""Totales y agrupación por zona del Libro de Entradas y Salidas."""

from datetime import date


# GENERAL = insumo transversal o movimiento sin zona.
ZONAS_LIBRO = {
    "EBANISTERIA": "Ebanistería",
    "PREPARACION": "Preparación",
    "PINTURA": "Pintura",
    "TAPICERIA": "Tapicería",
    "VIDRIERIA": "Vidriería",
    "TERMINACION": "Terminación",
    "OFICINA": "Oficina",
    "GENERAL": "General",
}

_ORDEN_ZONAS = [
    "EBANISTERIA", "PREPARACION", "PINTURA", "TAPICERIA", "VIDRIERIA", "TERMINACION", "OFICINA", "GENERAL",
]


def _acumular_por_zona(filas: list[dict]) -> list[dict]:
    """Totales por zona (movimientos, costo y cuántos sin costo), en el orden
    canónico del taller."""
    por_zona: dict = {}
    for fila in filas:
        acumulado = por_zona.setdefault(fila["zona"], {
            "zona": fila["zona"],
            "label": ZONAS_LIBRO.get(fila["zona"], fila["zona"]),
            "movimientos": 0,
            "costo": 0.0,
            "sin_costo": 0,
        })
        acumulado["movimientos"] += 1
        if fila["costo_total"] is None:
            acumulado["sin_costo"] += 1
        else:
            acumulado["costo"] = round(acumulado["costo"] + fila["costo_total"], 2)
    return sorted(
        por_zona.values(),
        key=lambda zona: (
            _ORDEN_ZONAS.index(zona["zona"]) if zona["zona"] in _ORDEN_ZONAS else len(_ORDEN_ZONAS)
        ),
    )


def construir_resumen(lado: str, desde: date, hasta: date, filas: list[dict]) -> dict:
    """Resumen del libro: movimientos, costo acumulado y desglose por zona."""
    return {
        "lado": lado,
        "desde": desde,
        "hasta": hasta,
        "movimientos": len(filas),
        "costo_total": round(sum(fila["costo_total"] for fila in filas if fila["costo_total"] is not None), 2),
        "movimientos_sin_costo": sum(1 for fila in filas if fila["costo_total"] is None),
        "por_zona": _acumular_por_zona(filas),
    }
