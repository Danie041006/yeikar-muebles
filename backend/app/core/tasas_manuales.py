"""Tasas capturadas para documentos de ventas y sus reportes."""

from decimal import Decimal

from sqlalchemy.orm import Session

from app.modules.catalogos.model import Moneda


def tasa_cop_documento(codigo: str, valor: Decimal | float | None) -> Decimal | None:
    """Devuelve COP por unidad; 1 en divisa es el valor ausente histórico."""
    if codigo == "COP":
        return Decimal("1")
    tasa = Decimal(str(valor)) if valor is not None else Decimal("0")
    if not tasa.is_finite() or tasa <= 0 or tasa == 1:
        return None
    # Guardia amplia de unidades, no una TRM sugerida: detecta factores
    # invertidos y marcadores como 2 cuando se esperan pesos por dólar.
    if codigo == "USD" and not Decimal("100") <= tasa <= Decimal("100000"):
        return None
    return tasa


def exigir_tasa_documento(db: Session, moneda_id: int, valor: float | None) -> Decimal | None:
    """Valida una tasa digitada. Una venta nativa puede carecer de equivalente."""
    if moneda_id == 1:
        return Decimal("1")
    if valor is None or valor == 1:
        return None
    moneda = db.get(Moneda, moneda_id)
    codigo = moneda.codigo if moneda else "unidad de la moneda"
    tasa = tasa_cop_documento(codigo, valor)
    if tasa is None:
        raise ValueError(f"Tasa inválida. Indica cuántos COP valen 1 {codigo} en esta operación.")
    return tasa


def tasas_del_documento(
    monedas: dict[int, str],
    moneda_documento_id: int,
    tasa_documento: Decimal | float | None,
    tasas_renglones: dict[str, float] | None,
) -> dict[int, Decimal]:
    """Tasas manuales del documento, en COP por unidad de cada moneda."""
    por_codigo = tasas_renglones or {}
    tasas = {}
    for moneda_id, codigo in monedas.items():
        valor = tasa_documento if moneda_id == moneda_documento_id else por_codigo.get(codigo)
        tasa = tasa_cop_documento(codigo, valor)
        if tasa is not None:
            tasas[moneda_id] = tasa
    return tasas
