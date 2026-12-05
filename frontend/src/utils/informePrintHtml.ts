import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import InformeCierre, { nombreMesInforme } from '../components/InformeCierre';
import type { InformeMensualResponse } from '../services/reportesService';

const CSS = `
  @page { size: A4 landscape; margin: 12mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #262118; font: 11px/1.35 Arial, sans-serif; }
  h2, h3, h4 { margin: 0 0 5px; }
  p, dl { margin: 5px 0; }
  .informe-periodo { border-bottom: 2px solid #947545; margin-bottom: 12px; padding-bottom: 6px; }
  .informe-vistazos { display: flex; gap: 8px; align-items: flex-start; flex-wrap: wrap; }
  .informe-vistazo { border: 1px solid #c8b997; padding: 8px; flex: 1; min-width: 180px; break-inside: avoid; }
  .informe-cifras div { display: flex; justify-content: space-between; gap: 8px; }
  .informe-cifras dd { margin: 0; font-weight: bold; text-align: right; }
  .informe-moneda { break-before: page; }
  .informe-seccion { margin: 10px 0; }
  .informe-tabla { width: 100%; border-collapse: collapse; }
  .informe-tabla td, .informe-tabla th { padding: 4px; border: 1px solid #ccc4b5; vertical-align: top; }
  .informe-tabla th, .informe-tabla tfoot td { background: #eee8dc; font-weight: bold; }
  .informe-tabla tr { break-inside: avoid; }
  .informe-tabla thead { display: table-header-group; }
  .informe-detalle > summary { margin: 6px 0 3px; }
  .cierre-inventario { margin: 8px 0; }
  .cierre-tarjetas { display: flex; gap: 6px; flex-wrap: wrap; margin: 5px 0; }
  .cierre-tarjeta { border: 1px solid #c8b997; padding: 5px 7px; flex: 1; min-width: 130px; }
  .cierre-total { border-top: 2px solid #947545; padding: 4px 0; margin-top: 4px; font-weight: bold; }
  .cierre-inventario h4 { margin: 7px 0 3px; font-size: 12px; }
  .cierre-inventario h5 { margin: 6px 0 2px; font-size: 11px; text-transform: uppercase; }
  .cierre-inventario h6 { margin: 5px 0 2px; font-size: 10px; text-transform: uppercase; }
  .text-right { text-align: right; }
  .tabular-nums { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .text-amber-800, .text-amber-900 { color: #794300; }
`;

export function buildInformePrintHtml(
  informe: InformeMensualResponse,
  modo: 'resumido' | 'detallado' = 'resumido',
): string {
  const contenido = renderToStaticMarkup(createElement(InformeCierre, { informe, imprimir: true, modo }));
  const etiqueta = modo === 'detallado' ? 'Detallado' : 'Resumido';
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<title>YEIKAR · Informe Mensual · ${nombreMesInforme(informe.mes)} · ${etiqueta}</title>
<style>${CSS}</style></head><body>
<h1>YEIKAR · Informe Mensual</h1>
${contenido}
</body></html>`;
}
