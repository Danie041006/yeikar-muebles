import type {
  CierreInventarioMoneda, CierreInventarioResponse,
} from '../../services/inventarioService';
import { fmtFechaVE } from '../../utils/fechas';
import { fmtNumero, nombreMoneda } from '../../utils/format';

const monto = (valor: number | null | undefined) => valor == null ? '—' : fmtNumero(valor, 2);
const cantidad = (valor: number | null | undefined) =>
  valor == null ? '—' : fmtNumero(valor, Number.isInteger(Number(valor)) ? 0 : 2);

function Tarjeta({ etiqueta, valor, tono = 'normal' }: {
  etiqueta: string; valor: string; tono?: 'normal' | 'amber' | 'gold';
}) {
  const color = tono === 'amber'
    ? 'text-amber-800'
    : tono === 'gold'
      ? 'text-yeikar-primary-dark'
      : 'text-yeikar-neutral';
  return (
    <div className="rounded-xl border border-yeikar-secondary-light/15 bg-yeikar-tertiary/20 px-3 py-2.5 cierre-tarjeta">
      <p className="text-[10px] font-mono uppercase tracking-widest text-yeikar-neutral/55">{etiqueta}</p>
      <p className={`mt-0.5 break-words font-mono text-lg font-extrabold ${color}`}>{valor}</p>
    </div>
  );
}

function SinCosto({ moneda }: { moneda: CierreInventarioMoneda }) {
  const nombres = moneda.grupos.flatMap((grupo) => grupo.subgrupos.flatMap((sub) =>
    sub.items.filter((item) => item.sin_costo).map((item) => item.nombre),
  ));
  if (nombres.length === 0) return null;
  const visibles = nombres.slice(0, 12);
  return (
    <p className="rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900">
      <b>{nombres.length} producto(s) sin costo registrado</b> (no suman al total a costo):
      {' '}{visibles.join(' · ')}{nombres.length > visibles.length ? ` · y ${nombres.length - visibles.length} más` : ''}.
      {' '}Corrige su costo en Inventario para que el cierre quede completo.
    </p>
  );
}

export default function CierreInventarioDetalle({
  cierre,
  moneda,
  ocultarResumen = false,
}: {
  cierre: CierreInventarioResponse;
  /** Si viene, solo pinta esa moneda (el informe separa USD/COP). */
  moneda?: string;
  ocultarResumen?: boolean;
}) {
  const monedas = moneda
    ? cierre.por_moneda.filter((fila) => fila.moneda === moneda)
    : cierre.por_moneda;

  const fechaCorte = `${fmtFechaVE(cierre.hasta)}${cierre.en_curso ? ' (al día de hoy)' : ' · 11:59 p. m.'}`;

  return (
    <div className="cierre-inventario space-y-5">
      <p className="text-xs text-yeikar-neutral/65">
        Existencias reconstruidas desde el kardex y valorizadas en la moneda de cada producto.
        Corte: <b>{fechaCorte}</b>. Valor a costo = lo que costó comprarlo; valor a venta = precio de lista actual.
        {cierre.kardex_desde && <> Kardex de productos desde <b>{fmtFechaVE(cierre.kardex_desde)}</b>.</>}
      </p>

      {monedas.length === 0 && (
        <p className="rounded-xl border border-yeikar-secondary-light/20 bg-yeikar-tertiary/20 px-3 py-3 text-sm text-yeikar-neutral/70">
          No hay existencias de reventa ni plásticos en {moneda ? `la moneda ${moneda}` : 'este corte'}.
        </p>
      )}

      {monedas.map((fila) => (
        <section key={fila.moneda} className="space-y-3" aria-label={`Cierre de inventario en ${fila.moneda}`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="font-headline text-base font-extrabold text-yeikar-neutral">
              {nombreMoneda(fila.moneda)}
              <span className="ml-2 font-mono text-xs text-yeikar-secondary">{fila.moneda}</span>
            </h4>
            <p className="text-xs text-yeikar-neutral/60">
              {cantidad(fila.unidades)} unidades · {fila.productos_sin_costo} sin costo
            </p>
          </div>

          {!ocultarResumen && (
            <div className="cierre-tarjetas grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <Tarjeta etiqueta="Unidades" valor={cantidad(fila.unidades)} />
              <Tarjeta etiqueta={`Valor a costo (${fila.moneda})`} valor={monto(fila.total_costo)} tono="gold" />
              <Tarjeta etiqueta={`Valor a venta (${fila.moneda})`} valor={monto(fila.total_venta)} />
              <Tarjeta etiqueta="Productos sin costo" valor={String(fila.productos_sin_costo)} tono={fila.productos_sin_costo ? 'amber' : 'normal'} />
            </div>
          )}

          {fila.grupos.length === 0 ? (
            <p className="text-sm text-yeikar-neutral/60">Sin existencias en esta moneda al corte.</p>
          ) : fila.grupos.map((grupo) => (
            <div key={grupo.nombre} className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-yeikar-secondary-light/20 pb-1">
                <h5 className="font-headline text-sm font-extrabold uppercase tracking-wide text-yeikar-secondary">
                  {grupo.nombre}
                </h5>
                <p className="font-mono text-xs text-yeikar-neutral/70">
                  {cantidad(grupo.unidades)} u · costo {monto(grupo.total_costo)} · venta {monto(grupo.total_venta)} {fila.moneda}
                </p>
              </div>

              {grupo.subgrupos.map((sub) => (
                <div key={`${grupo.nombre}-${sub.nombre}`} className="space-y-1">
                  {(grupo.subgrupos.length > 1 || sub.nombre !== grupo.nombre) && (
                    <h6 className="pt-1 text-xs font-bold uppercase tracking-wide text-yeikar-neutral/65">
                      {sub.nombre}
                    </h6>
                  )}
                  <div className="overflow-x-auto">
                    <table className="informe-tabla w-full text-left text-sm [&_td]:border-b [&_td]:border-yeikar-tertiary [&_td]:p-2 [&_td]:align-top [&_th]:p-2">
                      <thead className="bg-yeikar-tertiary/55 text-[11px] font-bold text-yeikar-secondary">
                        <tr>
                          <th scope="col">Producto</th>
                          <th scope="col" className="text-right">Stock</th>
                          <th scope="col" className="text-right">Costo unit. ({fila.moneda})</th>
                          <th scope="col" className="text-right">Valor a costo ({fila.moneda})</th>
                          <th scope="col" className="text-right">Precio venta ({fila.moneda})</th>
                          <th scope="col" className="text-right">Valor a venta ({fila.moneda})</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sub.items.map((item) => (
                          <tr key={`${item.producto_id}-${item.nombre}`}>
                            <td className="min-w-48">
                              <span className="font-semibold text-yeikar-neutral">{item.nombre}</span>
                              {item.codigo && <span className="ml-2 font-mono text-[11px] text-yeikar-neutral/50">{item.codigo}</span>}
                              {item.sin_costo && (
                                <span className="ml-2 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                  sin costo
                                </span>
                              )}
                              {item.costo_origen === 'CATALOGO' && !item.sin_costo && (
                                <span className="ml-2 rounded-full bg-yeikar-tertiary px-1.5 py-0.5 text-[10px] font-bold text-yeikar-secondary" title="No hay compra registrada: se usó el costo del catálogo">
                                  costo catálogo
                                </span>
                              )}
                            </td>
                            <td className="text-right font-mono tabular-nums">{cantidad(item.cantidad)}</td>
                            <td className="text-right font-mono tabular-nums">{monto(item.costo_unitario)}</td>
                            <td className="text-right font-mono tabular-nums">{monto(item.valor_costo)}</td>
                            <td className="text-right font-mono tabular-nums">{monto(item.precio_venta)}</td>
                            <td className="text-right font-mono tabular-nums">{monto(item.valor_venta)}</td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-yeikar-tertiary/40 font-bold">
                        <tr>
                          <td colSpan={3}>Subtotal {sub.nombre}</td>
                          <td className="text-right font-mono tabular-nums">{monto(sub.total_costo)}</td>
                          <td />
                          <td className="text-right font-mono tabular-nums">{monto(sub.total_venta)}</td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          ))}

          <SinCosto moneda={fila} />

          {fila.grupos.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-yeikar-neutral px-3 py-2.5 text-white cierre-total">
              <span className="font-headline text-sm font-extrabold">
                Total {fila.moneda} · {cantidad(fila.unidades)} unidades
              </span>
              <span className="font-mono text-sm font-bold">
                Costo {monto(fila.total_costo)} · Venta {monto(fila.total_venta)}
              </span>
            </div>
          )}
        </section>
      ))}

      {cierre.diferencias_kardex > 0 && (
        <p className="rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-900">
          <b>{cierre.diferencias_kardex} producto(s) con diferencia entre el kardex y el stock actual</b>
          {' '}(hay que revisarlos en Inventario): {cierre.productos_con_diferencia.slice(0, 8).join(' · ')}
          {cierre.productos_con_diferencia.length > 8 ? ` · y ${cierre.productos_con_diferencia.length - 8} más` : ''}.
          {' '}El cierre del mes en curso usa el stock real; los meses cerrados usan el kardex.
        </p>
      )}
    </div>
  );
}
