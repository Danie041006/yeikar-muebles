from decimal import Decimal


def costo_en_moneda_venta(
    costo: Decimal,
    moneda_costo_id: int,
    moneda_venta_id: int,
    tasas_cop: dict[int, Decimal],
) -> Decimal | None:
    """Usa solo la moneda del costo y la tasa confirmada para esta venta."""
    if costo == 0 or moneda_costo_id == moneda_venta_id:
        return costo
    if moneda_costo_id in tasas_cop and moneda_venta_id in tasas_cop:
        return costo * tasas_cop[moneda_costo_id] / tasas_cop[moneda_venta_id]
    return None
