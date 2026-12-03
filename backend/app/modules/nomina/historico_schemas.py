"""Captura y referencia contable de una planilla de nómina ya pagada."""

from datetime import date
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, model_validator

Importe = Annotated[Decimal, Field(ge=0, max_digits=15, decimal_places=2)]
Texto = Annotated[str, Field(min_length=1, max_length=500)]


class CapturaHistorica(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LineaHistorica(CapturaHistorica):
    concepto: Texto
    cliente: Texto | None = None
    cantidad: Annotated[str, Field(min_length=1, max_length=20)]
    precio_unitario: Importe | None = None
    total: Importe
    area: Texto | None = None


class FichaHistorica(CapturaHistorica):
    nombre: Texto
    total: Importe
    porcentaje_aguinaldo: Annotated[Decimal, Field(ge=0, le=100, decimal_places=2)] | None = None
    aguinaldo: Importe | None = None
    periodo_anotado: Texto | None = None
    lineas: list[LineaHistorica] = Field(default_factory=list)
    notas: list[Texto] = Field(default_factory=list)


class FilaHistorica(CapturaHistorica):
    nombre: Texto
    grupo: Texto
    calculado: Importe | None = None
    pagado: Importe | None = None
    ficha: FichaHistorica | None = None
    nota: Texto | None = None


class PlanillaHistorica(CapturaHistorica):
    total_calculado: Importe
    total_pagado: Importe
    filas: list[FilaHistorica] = Field(min_length=1)
    fichas_sin_vincular: list[FichaHistorica] = Field(default_factory=list)
    notas: list[Texto] = Field(default_factory=list)

    @model_validator(mode="after")
    def validar_totales(self) -> "PlanillaHistorica":
        """El consolidado se conserva aparte de los importes de las fichas."""
        for campo, total in (("calculado", self.total_calculado), ("pagado", self.total_pagado)):
            suma = sum((getattr(fila, campo) or Decimal("0") for fila in self.filas), Decimal("0"))
            if suma != total:
                raise ValueError(f"La suma de la columna {campo} es {suma}; el total declarado es {total}.")
        return self


class CajaHistorica(CapturaHistorica):
    movimiento_id: int = Field(gt=0)
    gasto_id: int = Field(gt=0)
    fecha: date
    cuenta_id: int = Field(gt=0)
    cuenta: Texto
    monto: Importe


class NominaHistorica(CapturaHistorica):
    planilla: PlanillaHistorica
    caja: CajaHistorica
    diferencia: Decimal
    motivo_diferencia: Texto | None = None


class ImportarNominaHistorica(CapturaHistorica):
    periodo_desde: date
    periodo_hasta: date
    movimiento_id: int = Field(gt=0)
    gasto_id: int = Field(gt=0)
    fecha_pago: date
    cuenta_codigo: Texto
    monto_caja: Importe
    motivo_diferencia: Texto | None = None
    planilla: PlanillaHistorica

    @model_validator(mode="after")
    def validar_periodo_y_diferencia(self) -> "ImportarNominaHistorica":
        if self.periodo_hasta < self.periodo_desde:
            raise ValueError("El final del período no puede ser anterior al inicio.")
        if self.planilla.total_pagado != self.monto_caja and not self.motivo_diferencia:
            raise ValueError("Indica el motivo si difieren la planilla y la salida en caja.")
        return self
