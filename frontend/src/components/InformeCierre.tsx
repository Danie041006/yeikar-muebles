import type { ReactNode } from 'react';
import type {
  EstadoPorMoneda, InformeMensualResponse, PendientePagoLinea, ResumenMoneda,
} from '../services/reportesService';
import type { CierreInventarioMoneda } from '../services/inventarioService';
import { fmtFechaVE } from '../utils/fechas';
import { fmtNumero, nombreMoneda } from '../utils/format';
import { fmtCantidadHumana } from '../utils/cantidades';
import CierreInventarioDetalle from './Inventario/CierreInventarioDetalle';

export function nombreMesInforme(mes: string) {
  const fecha = new Date(`${mes}-01T12:00:00`);
  return fecha.toLocaleDateString('es-VE', { month: 'long', year: 'numeric' });
}

const monto = (valor: number | null | undefined) => valor == null ? '—' : fmtNumero(valor, 2);

function Seccion({ titulo, descripcion, children }: {
  titulo: string; descripcion?: string; children: ReactNode;
}) {
  return (
    <section className="informe-seccion space-y-4 rounded-2xl border border-yeikar-secondary-light/20 bg-white p-4 sm:p-5">
      <div>
        <h3 className="font-headline text-lg font-extrabold text-yeikar-neutral">{titulo}</h3>
        {descripcion && <p className="mt-1 text-sm text-yeikar-neutral/65">{descripcion}</p>}
      </div>
      {children}
    </section>
  );
}

function Tabla({ columnas, children, pie }: {
  columnas: string[]; children: ReactNode; pie?: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="informe-tabla w-full text-left text-sm [&_td]:border-b [&_td]:border-yeikar-tertiary [&_td]:p-2.5 [&_td]:align-top [&_th]:p-2.5">
        <thead className="bg-yeikar-tertiary/55 text-xs font-bold text-yeikar-secondary">
          <tr>{columnas.map((columna) => <th key={columna} scope="col">{columna}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
        {pie && <tfoot className="bg-yeikar-tertiary/40 font-bold">{pie}</tfoot>}
      </table>
    </div>
  );
}

function Cifra({ valor }: { valor: number | null | undefined }) {
  return <td className="text-right font-mono tabular-nums whitespace-nowrap">{monto(valor)}</td>;
}

function Vistazo({ fila, comparacion, inventario, onSelect, activa }: {
  fila: ResumenMoneda;
  comparacion?: ResumenMoneda;
  inventario?: CierreInventarioMoneda;
  onSelect?: () => void;
  activa: boolean;
}) {
  const valores = [
    { label: 'Ventas netas', valor: fila.vendido, anterior: comparacion?.vendido },
    { label: 'Cobrado en ventas', valor: fila.cobrado, anterior: comparacion?.cobrado },
    { label: 'Gastos registrados', valor: fila.gastos_registrados },
    { label: 'Por cobrar', valor: fila.por_cobrar },
    { label: 'Por pagar', valor: fila.por_pagar },
    { label: 'Resultado del mes', valor: fila.utilidad },
    ...(inventario ? [
      { label: 'Inventario a costo', valor: inventario.total_costo },
      { label: 'Inventario a venta', valor: inventario.total_venta },
    ] : []),
  ];
  return (
    <section className={`informe-vistazo rounded-2xl border bg-white p-4 ${
      activa ? 'border-yeikar-primary-dark ring-1 ring-yeikar-primary/45' : 'border-yeikar-secondary-light/20'
    }`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-headline font-extrabold text-yeikar-neutral">
          {nombreMoneda(fila.moneda)} <span className="ml-1 font-mono text-xs text-yeikar-secondary">{fila.moneda}</span>
        </h3>
        {onSelect && (
          <button type="button" aria-pressed={activa} onClick={onSelect}
            className="shrink-0 rounded-lg bg-yeikar-tertiary px-2.5 py-1.5 text-xs font-bold text-yeikar-secondary hover:bg-yeikar-primary/25">
            Ver detalle <span className="sr-only">en {fila.moneda}</span>
          </button>
        )}
      </div>
      <p className="mt-3 text-xs font-semibold text-yeikar-neutral/65">Saldo al cierre</p>
      <p className="break-words font-mono text-xl font-extrabold text-yeikar-neutral">{monto(fila.disponible)}</p>
      {comparacion && <p className="text-xs text-yeikar-neutral/60">Mes anterior: {monto(comparacion.disponible)}</p>}
      <dl className="informe-cifras mt-3 grid gap-2 border-t border-yeikar-tertiary pt-3">
        {valores.map(({ label, valor, anterior }) => (
          <div key={label} className="flex items-baseline justify-between gap-3">
            <dt className="text-xs text-yeikar-neutral/70">{label}
              {anterior != null && <span className="block text-[11px]">Anterior: {monto(anterior)}</span>}
            </dt>
            <dd className={`text-right font-mono text-xs font-bold ${valor == null ? 'text-amber-800' : 'text-yeikar-neutral'}`}>
              {valor == null ? 'Por validar' : monto(valor)}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Caja({ informe, fila, imprimir }: {
  informe: InformeMensualResponse; fila: ResumenMoneda; imprimir: boolean;
}) {
  const cuentas = informe.saldos_caja.filter((cuenta) => cuenta.moneda === fila.moneda);
  return (
    <Seccion titulo="Caja y bancos" descripcion="Las entradas y salidas incluyen los traspasos de cada cuenta. Los ajustes se muestran aparte.">
      {cuentas.length === 0 ? <p className="text-sm">Sin cuentas en esta moneda.</p> : (
        <Tabla columnas={['Cuenta', 'Saldo inicial', 'Entradas', 'Salidas', 'Ajustes', 'Saldo al cierre']}
          pie={<tr><td>Total {fila.moneda}</td><Cifra valor={fila.saldo_inicial} /><Cifra valor={fila.ingresos} />
            <Cifra valor={fila.egresos} /><Cifra valor={fila.ajustes} /><Cifra valor={fila.disponible} /></tr>}>
          {cuentas.map((cuenta) => (
            <tr key={cuenta.metodo_caja_id}>
              <td className="min-w-32">
                {imprimir ? cuenta.nombre : (
                  <a className="font-semibold text-yeikar-secondary underline underline-offset-2"
                    href={`/cuentas?cuenta=${cuenta.metodo_caja_id}&moneda=${fila.moneda}&desde=${informe.desde}&hasta=${informe.hasta}`}>
                    {cuenta.nombre}
                  </a>
                )}
              </td>
              <Cifra valor={cuenta.saldo_inicial} /><Cifra valor={cuenta.entradas} />
              <Cifra valor={cuenta.salidas} /><Cifra valor={cuenta.ajustes} /><Cifra valor={cuenta.saldo} />
            </tr>
          ))}
        </Tabla>
      )}
      {(Number(fila.traspasos_entrada) !== 0 || Number(fila.traspasos_salida) !== 0) && (
        <p className="text-sm text-yeikar-neutral/70">
          De esos movimientos, {monto(fila.traspasos_entrada)} entraron por traspasos y {monto(fila.traspasos_salida)} salieron por traspasos.
        </p>
      )}
    </Seccion>
  );
}

function Ventas({ estado, informe, imprimir, detallado }: {
  estado: EstadoPorMoneda; informe: InformeMensualResponse; imprimir: boolean; detallado: boolean;
}) {
  const ventas = estado.ventas;
  const cantidad = ventas.cantidad_contado + ventas.cantidad_credito;
  const proporcion = (n: number) => cantidad ? `${fmtNumero(n * 100 / cantidad, 1)} %` : '—';
  const lineas = informe.control_interno_ingresos.lineas.filter((linea) => linea.moneda === estado.moneda);
  return (
    <Seccion titulo="Ventas y cobros" descripcion="Contado: liquidada al vender. A crédito: dejó saldo ese día, aunque se haya pagado después.">
      <Tabla columnas={['Condición al vender', 'Ventas', '% de ventas', `Importe en ${estado.moneda}`]}
        pie={<tr><td>Ventas netas del mes</td><td colSpan={2}>{cantidad} ventas</td><Cifra valor={ventas.total_ventas_netas} /></tr>}>
        <tr><td>De contado</td><td>{ventas.cantidad_contado}</td><td>{proporcion(ventas.cantidad_contado)}</td><Cifra valor={ventas.contado} /></tr>
        <tr><td>A crédito</td><td>{ventas.cantidad_credito}</td><td>{proporcion(ventas.cantidad_credito)}</td><Cifra valor={ventas.credito} /></tr>
        <tr><td>Descuentos al cobrar</td><td colSpan={2} /><Cifra valor={-Number(ventas.descuentos)} /></tr>
        <tr><td>Devoluciones</td><td colSpan={2} /><Cifra valor={-Number(ventas.devoluciones)} /></tr>
      </Tabla>
      {ventas.cantidad_tasa_pendiente > 0 && (
        <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">
          {ventas.cantidad_tasa_pendiente} ventas en divisa no tienen tasa manual confirmada; su equivalente en COP no se incluye.
        </p>
      )}
      {(!imprimir || detallado) && lineas.length > 0 && (
        <details open={imprimir || undefined} className="informe-detalle">
          <summary className="cursor-pointer py-2 text-sm font-bold text-yeikar-secondary">Detalle de ventas y devoluciones ({lineas.length})</summary>
          <Tabla columnas={['Fecha', 'Cliente y producto', 'Cant.', 'Venta', 'Costo', 'Utilidad bruta', 'Margen bruto']}>
            {lineas.map((linea, idx) => (
              <tr key={`${linea.venta_id}-${idx}`}>
                <td className="whitespace-nowrap">{fmtFechaVE(linea.fecha)}</td>
                <td className="min-w-48">
                  <span className="font-semibold">{linea.cliente}</span><br />{linea.producto}
                  {linea.costo_pendiente && <p className="mt-1 text-xs text-amber-800">{linea.costo_pendiente}</p>}
                </td>
                <td>{fmtCantidadHumana(Number(linea.cantidad))}</td>
                <Cifra valor={linea.precio_venta} /><Cifra valor={linea.precio_costo} /><Cifra valor={linea.utilidad} />
                <td className="text-right font-mono tabular-nums">
                  {linea.utilidad != null && Number(linea.precio_venta) > 0
                    ? `${fmtNumero(Number(linea.utilidad) * 100 / Number(linea.precio_venta), 1)} %`
                    : '—'}
                </td>
              </tr>
            ))}
          </Tabla>
        </details>
      )}
    </Seccion>
  );
}

function Cartera({ informe, fila, imprimir, detallado }: {
  informe: InformeMensualResponse; fila: ResumenMoneda; imprimir: boolean; detallado: boolean;
}) {
  const clientes = new Map<number, { nombre: string; saldo: number; filas: PendientePagoLinea[] }>();
  for (const deuda of informe.pendientes_de_pago.lineas) {
    if (deuda.moneda !== fila.moneda) continue;
    const cliente = clientes.get(deuda.cliente_id) ?? { nombre: deuda.cliente, saldo: 0, filas: [] };
    cliente.saldo += Number(deuda.saldo_en_moneda);
    cliente.filas.push(deuda);
    clientes.set(deuda.cliente_id, cliente);
  }
  const proveedores = informe.cuentas_por_pagar.filter((deuda) => deuda.moneda === fila.moneda);
  const ordenados = [...clientes.entries()].sort(([, a], [, b]) => b.saldo - a.saldo);
  const resumido = imprimir && !detallado;
  const visibles = resumido ? ordenados.slice(0, 10) : ordenados;
  const resto = resumido ? ordenados.slice(10) : [];
  return (
    <Seccion titulo="Cartera al cierre" descripcion="Los abonos y descuentos posteriores al corte se reflejan en el período en que se hicieron.">
      <h4 className="font-headline font-bold">Por cobrar · {monto(fila.por_cobrar)} {fila.moneda}</h4>
      {clientes.size === 0 && <p className="text-sm">Sin clientes con saldo pendiente.</p>}
      {clientes.size > 0 && (resumido ? (
        <Tabla columnas={['Cliente', 'Saldo', 'Desde']}>
          {visibles.map(([id, cliente]) => (
            <tr key={id}>
              <td>{cliente.nombre}</td>
              <Cifra valor={cliente.saldo} />
              <td className="whitespace-nowrap">{fmtFechaVE(cliente.filas[0].fecha)}</td>
            </tr>
          ))}
        </Tabla>
      ) : (
        ordenados.map(([id, cliente]) => (
          <details key={id} open={imprimir || undefined} className="informe-detalle border-b border-yeikar-tertiary">
            <summary className="cursor-pointer py-2 text-sm font-medium">
              <span className="font-bold">{cliente.nombre}</span> · {monto(cliente.saldo)}
              <span className="ml-2 text-yeikar-neutral/65">Desde {fmtFechaVE(cliente.filas[0].fecha)}</span>
            </summary>
            <Tabla columnas={['Pedido', 'Fecha', 'Detalle', 'Total', 'Abonos', 'Descuentos', 'Saldo']}>
              {cliente.filas.map((deuda) => (
                <tr key={deuda.pedido_id}>
                  <td>#{deuda.pedido_id}{deuda.venta_id == null && <p className="text-xs">Sin facturar</p>}</td>
                  <td className="whitespace-nowrap">{fmtFechaVE(deuda.fecha)}</td>
                  <td className="min-w-40 break-words">{deuda.producto}</td>
                  <Cifra valor={deuda.total_en_moneda} /><Cifra valor={deuda.pagado_en_moneda} />
                  <Cifra valor={deuda.descontado_en_moneda} /><Cifra valor={deuda.saldo_en_moneda} />
                </tr>
              ))}
            </Tabla>
          </details>
        ))
      ))}
      {resto.length > 0 && (
        <p className="text-sm text-yeikar-neutral/70">
          Otros {resto.length} clientes con saldo{' '}
          {monto(resto.reduce((total, [, cliente]) => total + cliente.saldo, 0))} {fila.moneda}.
        </p>
      )}
      <h4 className="font-headline font-bold">Por pagar a proveedores · {monto(fila.por_pagar)} {fila.moneda}</h4>
      {proveedores.length === 0 ? <p className="text-sm">Sin deudas registradas con proveedores.</p> : (
        <Tabla columnas={['Proveedor', 'Fecha', 'Concepto', 'Total', 'Pagado', 'Saldo']}>
          {proveedores.map((deuda) => (
            <tr key={deuda.id}>
              <td>{deuda.proveedor}</td><td className="whitespace-nowrap">{fmtFechaVE(deuda.fecha)}</td>
              <td>{deuda.descripcion ?? `Deuda #${deuda.id}`}</td>
              <Cifra valor={deuda.total} /><Cifra valor={deuda.pagado} /><Cifra valor={deuda.saldo} />
            </tr>
          ))}
        </Tabla>
      )}
    </Seccion>
  );
}

const DESTINOS = {
  NEGOCIO: 'Gasto del negocio',
  INVENTARIO: 'Compra de inventario',
  PRODUCCION: 'Costo de producción',
  OTROS: 'Otros, fuera del resultado operativo',
};

function Gastos({ informe, fila, imprimir, detallado }: {
  informe: InformeMensualResponse; fila: ResumenMoneda; imprimir: boolean; detallado: boolean;
}) {
  const grupos = informe.gastos_por_clasificacion.filter((grupo) => grupo.moneda === fila.moneda);
  const resumido = imprimir && !detallado;
  return (
    <Seccion titulo="En qué se gastó" descripcion="Gastos registrados en el mes, de mayor a menor. Las salidas reales se consultan en Caja.">
      {grupos.length === 0 && <p className="text-sm">Sin gastos registrados en esta moneda.</p>}
      {grupos.length > 0 && (resumido ? (
        <Tabla columnas={['Clasificación', 'Destino', 'Registros', 'Total']}>
          {grupos.map((grupo) => (
            <tr key={`${grupo.destino}-${grupo.nombre}`}>
              <td>{grupo.nombre}</td>
              <td>{DESTINOS[grupo.destino]}</td>
              <td className="text-right">{grupo.detalles.length}</td>
              <Cifra valor={grupo.total} />
            </tr>
          ))}
        </Tabla>
      ) : (
        grupos.map((grupo) => (
          <details key={`${grupo.destino}-${grupo.nombre}`} open={imprimir || undefined} className="informe-detalle border-b border-yeikar-tertiary">
            <summary className="cursor-pointer py-2 text-sm">
              <b>{grupo.nombre} · {monto(grupo.total)}</b>
              <span className="ml-2 text-yeikar-neutral/65">{DESTINOS[grupo.destino]} · {grupo.detalles.length} registros</span>
            </summary>
            <Tabla columnas={['Fecha', 'Concepto', 'Tipo de gasto', 'Monto']}>
              {grupo.detalles.map((gasto) => (
                <tr key={gasto.id}>
                  <td className="whitespace-nowrap">{fmtFechaVE(gasto.fecha)}</td>
                  <td className="min-w-40 break-words">
                    {imprimir ? gasto.descripcion : (
                      <a className="text-yeikar-secondary underline underline-offset-2" href={`/gastos?gasto=${gasto.id}`}>
                        {gasto.descripcion}
                      </a>
                    )}
                  </td>
                  <td>{gasto.tipo}</td><Cifra valor={gasto.monto} />
                </tr>
              ))}
            </Tabla>
          </details>
        ))
      ))}
    </Seccion>
  );
}

function Resultado({ estado }: { estado: EstadoPorMoneda }) {
  const calculo = [
    ['Ventas netas', estado.ventas.total_ventas_netas],
    ['Costo de lo vendido', estado.compras_netas],
    ['Utilidad bruta', estado.utilidad_bruta],
    ['Gastos del negocio', estado.gastos.total_gastos],
    ['Resultado del mes', estado.utilidad_periodo],
  ] as const;
  return (
    <Seccion titulo="Resultado del mes" descripcion="En la moneda indicada. Los costos de producción e inventario se reconocen en lo vendido; los gastos comunes conservan su moneda.">
      <Tabla columnas={['Concepto', estado.moneda]}>
        {calculo.map(([etiqueta, valor]) => (
          <tr key={etiqueta}>
            <td>{etiqueta}</td>
            {valor == null ? <td className="text-right text-amber-800">Pendiente de validar</td> : <Cifra valor={valor} />}
          </tr>
        ))}
      </Tabla>
      {estado.costos_pendientes > 0 && (
        <p className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-900">
          {estado.costos_pendientes} renglones sin costo verificable. El detalle de ventas indica cuáles faltan.
        </p>
      )}
      <p className="text-sm text-yeikar-neutral/70">
        Compras registradas: {monto(estado.compras.total_compras_brutas)} {estado.moneda}.
        {estado.corte_registrado
          ? ` Inventario inicial: ${monto(estado.total_inventarios_iniciales)} · final: ${monto(estado.total_inventarios_finales)}.`
          : ' Corte de inventario sin registrar en esta moneda.'}
      </p>
    </Seccion>
  );
}

export default function InformeCierre({ informe, moneda, onMoneda, imprimir = false, modo = 'resumido' }: {
  informe: InformeMensualResponse;
  moneda?: string;
  onMoneda?: (moneda: string) => void;
  imprimir?: boolean;
  modo?: 'resumido' | 'detallado';
}) {
  const filas = informe.resumen.por_moneda;
  const activa = filas.find((fila) => fila.moneda === moneda) ?? filas[0];
  const detalle = imprimir ? filas : activa ? [activa] : [];
  const detallado = imprimir && modo === 'detallado';
  return (
    <article className="informe-cierre space-y-6">
      <div className="informe-periodo rounded-2xl bg-yeikar-neutral px-5 py-4 text-white">
        <p className="text-xs font-bold uppercase tracking-widest text-yeikar-primary">
          {imprimir ? (modo === 'detallado' ? 'Informe detallado' : 'Informe resumido') : 'Cierre financiero'}
        </p>
        <h2 className="mt-1 font-headline text-2xl font-black capitalize">{nombreMesInforme(informe.mes)}</h2>
        <p className="mt-1 text-sm text-white/75">
          {fmtFechaVE(informe.desde)} al {fmtFechaVE(informe.hasta)}
          {informe.en_curso && ' · Mes en curso'}
          {informe.comparacion && ` · Comparación con ${nombreMesInforme(informe.comparacion.mes)}`}
        </p>
      </div>
      <div className="informe-vistazos grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {filas.map((fila) => {
          const inventario = informe.cierre_inventario?.por_moneda.find((m) => m.moneda === fila.moneda);
          return <Vistazo key={fila.moneda} fila={fila} activa={!imprimir && fila === activa}
            comparacion={informe.comparacion?.por_moneda.find((r) => r.moneda === fila.moneda)}
            inventario={inventario}
            onSelect={onMoneda ? () => onMoneda(fila.moneda) : undefined} />;
        })}
      </div>
      {detalle.map((fila) => {
        const estado = informe.estado_resultados_por_moneda.find((r) => r.moneda === fila.moneda);
        return (
          <section key={fila.moneda} className="informe-moneda space-y-4" aria-label={`Detalle en ${fila.moneda}`}>
            <h2 className="font-headline text-xl font-extrabold text-yeikar-neutral">Detalle · {nombreMoneda(fila.moneda)} ({fila.moneda})</h2>
            <Caja informe={informe} fila={fila} imprimir={imprimir} />
            {informe.cierre_inventario && (
              <Seccion
                titulo="Cierre de inventario"
                descripcion="Existencias de reventa y plásticos al corte, valorizadas a costo real y a precio de venta. Es informativo: no altera el corte manual del resultado."
              >
                <CierreInventarioDetalle cierre={informe.cierre_inventario} moneda={fila.moneda} />
              </Seccion>
            )}
            {estado && <Ventas estado={estado} informe={informe} imprimir={imprimir} detallado={detallado} />}
            <Cartera informe={informe} fila={fila} imprimir={imprimir} detallado={detallado} />
            <Gastos informe={informe} fila={fila} imprimir={imprimir} detallado={detallado} />
            {estado && <Resultado estado={estado} />}
          </section>
        );
      })}
    </article>
  );
}
