import { expect, test } from '@playwright/test';

const resumen = (moneda: string, disponible: string) => ({
  moneda, disponible, saldo_inicial: '1000.00', ingresos: '400.00', egresos: '200.00',
  ajustes: '0.00', traspasos_entrada: '0.00', traspasos_salida: '0.00',
  vendido: '255.00', cobrado: '50.00', gastos_registrados: '20.00', por_cobrar: '195.00',
  por_pagar: '0.00', utilidad: null,
});

test('el cierre muestra saldos por cuenta y el PDF usa el mismo mes y monedas', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-01T14:00:00Z'));
  await page.addInitScript(() => {
    localStorage.setItem('token', 'qa-interceptada-sin-credenciales');
    localStorage.setItem('yeikar_pin_omitido_1', '1');
  });
  await page.route('**/api/**', async (ruta) => {
    const url = new URL(ruta.request().url());
    if (url.pathname === '/api/auth/me') {
      return ruta.fulfill({ json: {
        id: 1, nombre_usuario: 'dueno_qa', nombre: 'Dueño QA', activo: true,
        roles: [{ id: 1, nombre: 'Dueño' }],
        modulos: [{ modulo: 'reportes', gestionar: true }],
      } });
    }
    if (url.pathname === '/api/v1/reports/informe-mensual') {
      const mes = url.searchParams.get('mes')!;
      const hasta = mes === '2026-11' ? '2026-11-30' : `${mes}-01`;
      return ruta.fulfill({ json: {
        mes, desde: `${mes}-01`, hasta, en_curso: mes === '2026-12',
        resumen: { por_moneda: [resumen('COP', '1253.45'), resumen('USD', '254.56')] },
        control_interno_ingresos: { lineas: [] },
        pendientes_de_pago: { lineas: [] },
        estado_resultados_por_moneda: [],
        gastos_por_clasificacion: [], cuentas_por_pagar: [],
        saldos_caja: [
          { metodo_caja_id: 4, nombre: 'Bancolombia', moneda: 'COP', saldo_inicial: '1000.00',
            entradas: '253.45', salidas: '0.00', ajustes: '0.00', saldo: '1253.45' },
          { metodo_caja_id: 2, nombre: 'Efectivo en Dólares', moneda: 'USD', saldo_inicial: '200.00',
            entradas: '54.56', salidas: '0.00', ajustes: '0.00', saldo: '254.56' },
        ],
      } });
    }
    return ruta.fulfill({ json: [] });
  });

  await page.goto('/reportes');
  await page.getByRole('button', { name: 'Mes anterior' }).click();
  await expect(page.getByRole('heading', { name: /noviembre de 2026/i })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Bancolombia' }))
    .toHaveAttribute('href', '/cuentas?cuenta=4&moneda=COP&desde=2026-11-01&hasta=2026-11-30');
  await page.getByRole('button', { name: 'Ver detalle en USD' }).click();
  await expect(page.getByRole('link', { name: 'Efectivo en Dólares' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '254,56', exact: true }).first()).toBeVisible();

  const imprimir = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'PDF resumido' }).click();
  const pdf = await imprimir;
  await expect(pdf.getByText('Informe resumido')).toBeVisible();
  await expect(pdf.getByRole('heading', { name: /noviembre de 2026/i })).toBeVisible();
  await expect(pdf.getByRole('cell', { name: 'Bancolombia', exact: true })).toBeVisible();
  await expect(pdf.getByRole('cell', { name: '254,56', exact: true }).first()).toBeVisible();

  const detallado = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'PDF detallado' }).click();
  const pdfDetalle = await detallado;
  await expect(pdfDetalle.getByText('Informe detallado')).toBeVisible();
});
