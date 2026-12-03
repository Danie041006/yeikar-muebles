import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import type { FichaNominaHistorica, NominaHistorica } from '../../services/nominaService';
import { fmtFechaVE } from '../../utils/fechas';
import { fmtNumero } from '../../utils/format';

const monto = (valor: number | string | null) => valor == null ? '—' : `${fmtNumero(valor)} COP`;

function Ficha({ ficha }: { ficha: FichaNominaHistorica }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <p>Total de la ficha: <b className="font-mono">{monto(ficha.total)}</b></p>
        {ficha.periodo_anotado && <p>Período en la ficha: {ficha.periodo_anotado}</p>}
        {ficha.aguinaldo != null && (
          <p className="text-amber-900">
            Aguinaldo anotado{ficha.porcentaje_aguinaldo != null && ` (${fmtNumero(ficha.porcentaje_aguinaldo)} %)`}:
            {' '}<b className="font-mono">{monto(ficha.aguinaldo)}</b>
          </p>
        )}
      </div>
      {ficha.lineas.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr>
                <th scope="col" className="table-th">Trabajo o concepto</th>
                <th scope="col" className="table-th">Cliente / destino</th>
                <th scope="col" className="table-th text-right">Cant.</th>
                <th scope="col" className="table-th text-right">Precio unitario</th>
                <th scope="col" className="table-th text-right">Total anotado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-yeikar-secondary-light/10">
              {ficha.lineas.map((linea, indice) => (
                <tr key={indice}>
                  <td className="table-td min-w-36">
                    {linea.concepto}
                    {linea.area && <span className="block text-xs text-yeikar-neutral/65">{linea.area}</span>}
                  </td>
                  <td className="table-td">{linea.cliente ?? '—'}</td>
                  <td className="table-td text-right font-mono whitespace-nowrap">{linea.cantidad}</td>
                  <td className="table-td text-right font-mono whitespace-nowrap">{monto(linea.precio_unitario)}</td>
                  <td className="table-td text-right font-mono font-bold whitespace-nowrap">{monto(linea.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {ficha.notas.map((nota) => <p key={nota} className="text-sm text-yeikar-neutral/75">{nota}</p>)}
    </div>
  );
}

export default function DetalleNominaHistorica({ historico }: { historico: NominaHistorica }) {
  const { esAdmin, hasModulo } = useAuth();
  const { planilla, caja, diferencia, motivo_diferencia } = historico;
  const enlaceCaja = `/cuentas?cuenta=${caja.cuenta_id}&moneda=COP&desde=${caja.fecha}&hasta=${caja.fecha}`;
  const referenciaCaja = `${caja.cuenta} · ${fmtFechaVE(caja.fecha)} · Movimiento #${caja.movimiento_id} · Gasto #${caja.gasto_id}`;

  return (
    <div className="space-y-5">
      <section aria-label="Cuadre con caja" className="rounded-xl border border-yeikar-primary/30 bg-yeikar-tertiary/40 p-4">
        <dl className="grid gap-3 sm:grid-cols-3">
          <div>
            <dt className="text-xs font-semibold text-yeikar-neutral/70">Calculado en planilla</dt>
            <dd className="font-mono font-bold">{monto(planilla.total_calculado)}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-yeikar-neutral/70">Pagado según planilla</dt>
            <dd className="font-mono font-bold">{monto(planilla.total_pagado)}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold text-yeikar-neutral/70">Registrado en caja al importar</dt>
            <dd className="font-mono font-extrabold text-yeikar-secondary">{monto(caja.monto)}</dd>
          </div>
        </dl>
        <p className="mt-3 text-sm">
          {esAdmin || hasModulo('cuentas') ? (
            <Link className="font-semibold underline underline-offset-2" to={enlaceCaja}>{referenciaCaja}</Link>
          ) : referenciaCaja}
        </p>
        {Number(diferencia) !== 0 && (
          <p className="mt-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
            <b>Diferencia por conciliar: {monto(diferencia)}.</b> {motivo_diferencia}
          </p>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="font-headline font-bold text-yeikar-secondary">Trabajadores y conceptos de la planilla</h3>
        <p className="text-sm text-yeikar-neutral/75">
          Abre cada renglón para ver su ficha. El aguinaldo anotado es informativo y no se sumó al saldo.
        </p>
        {planilla.filas.map((fila, indice) => (
          <details key={indice} className="rounded-xl border border-yeikar-secondary-light/20 bg-white">
            <summary className="cursor-pointer px-3 py-2 text-sm text-yeikar-secondary">
              <span className="font-headline font-bold">{fila.nombre}</span>
              <span className="ml-2 text-xs text-yeikar-neutral/70">{fila.grupo}</span>
              <span className="ml-2 font-mono font-bold">
                {fila.pagado == null ? 'Sin importe pagado en planilla' : monto(fila.pagado)}
              </span>
            </summary>
            <div className="space-y-2 border-t border-yeikar-secondary-light/10 p-3">
              <p className="text-sm">Calculado en consolidado: <b>{monto(fila.calculado)}</b></p>
              {fila.nota && <p className="text-sm text-amber-900">{fila.nota}</p>}
              {fila.ficha ? (
                <>
                  <p className="text-sm font-semibold">Ficha: {fila.ficha.nombre}</p>
                  <Ficha ficha={fila.ficha} />
                </>
              ) : <p className="text-sm text-yeikar-neutral/70">Sin ficha individual vinculada.</p>}
            </div>
          </details>
        ))}
      </section>

      {planilla.fichas_sin_vincular.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-headline font-bold text-yeikar-secondary">Fichas con vínculo por confirmar</h3>
          {planilla.fichas_sin_vincular.map((ficha, indice) => (
            <details key={indice} className="rounded-xl border border-yeikar-primary/30 p-3">
              <summary className="cursor-pointer pb-1 font-semibold">{ficha.nombre}</summary>
              <Ficha ficha={ficha} />
            </details>
          ))}
        </section>
      )}

      {planilla.notas.map((nota) => <p key={nota} className="text-sm text-yeikar-neutral/75">{nota}</p>)}
    </div>
  );
}
