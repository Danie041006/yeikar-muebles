import { expect, test, type Page } from '@playwright/test';

const usuario = {
  id: 1,
  nombre_usuario: 'owner_qa',
  nombre: 'Dueño QA',
  activo: true,
  roles: [{ id: 1, nombre: 'Dueño' }],
  modulos: [
    'dashboard', 'inventario', 'reportes', 'ventas', 'cotizaciones', 'pedidos',
    'clientes', 'productos', 'materiales', 'produccion', 'cuentas', 'gastos',
    'facturacion', 'nomina', 'envios', 'empleados', 'usuarios',
  ].map((modulo) => ({ modulo, gestionar: true })),
};

const item = (nombre: string, cantidad: number, costo: number, venta: number, sinCosto = false) => ({
  producto_id: nombre.length,
  nombre,
  codigo: '404-0000-0',
  categoria: 'COLCHONES',
  subcategoria: null,
  cantidad,
  costo_unitario: sinCosto ? null : costo,
  valor_costo: sinCosto ? null : cantidad * costo,
  precio_venta: venta,
  valor_venta: cantidad * venta,
  sin_costo: sinCosto,
  costo_origen: sinCosto ? null : 'COMPRA',
});

const cierre = (mes: string) => ({
  mes,
  desde: `${mes}-01`,
  hasta: mes === '2026-12' ? '2026-12-05' : '2026-11-30',
  en_curso: mes === '2026-12',
  diferencias_kardex: 1,
  productos_con_diferencia: ['COCINA MABE DE 6 HORNILLAS'],
  kardex_desde: '2026-09-03',
  por_moneda: [
    {
      moneda: 'USD',
      unidades: 3,
      total_costo: 700,
      total_venta: 1000,
      productos_sin_costo: 1,
      grupos: [
        {
          nombre: 'COLCHONES', unidades: 2, total_costo: 600, total_venta: 800, productos_sin_costo: 0,
          subgrupos: [{
            nombre: 'COLCHONES', unidades: 2, total_costo: 600, total_venta: 800, productos_sin_costo: 0,
            items: [item(`COLCHON ${mes}`, 2, 300, 400)],
          }],
        },
        {
          nombre: 'ELECTRODOMÉSTICOS', unidades: 1, total_costo: 100, total_venta: 200, productos_sin_costo: 1,
          subgrupos: [{
            nombre: 'NEVERAS', unidades: 1, total_costo: 100, total_venta: 200, productos_sin_costo: 1,
            items: [item(`NEVERA ${mes}`, 1, 0, 200, true)],
          }],
        },
      ],
    },
    {
      moneda: 'COP',
      unidades: 1,
      total_costo: 1000,
      total_venta: 1500,
      productos_sin_costo: 0,
      grupos: [{
        nombre: 'COLCHONES', unidades: 1, total_costo: 1000, total_venta: 1500, productos_sin_costo: 0,
        subgrupos: [{
          nombre: 'COLCHONES', unidades: 1, total_costo: 1000, total_venta: 1500, productos_sin_costo: 0,
          items: [item(`COLCHON COP ${mes}`, 1, 1000, 1500)],
        }],
      }],
    },
  ],
});

async function preparar(page: Page) {
  let ultimoMes = '';
  await page.addInitScript(() => {
    localStorage.setItem('token', 'qa-interceptada-sin-credenciales');
    localStorage.setItem('yeikar_pin_omitido_1', '1');
  });
  await page.route('**/api/**', async (ruta) => {
    const url = new URL(ruta.request().url());
    if (url.pathname === '/api/auth/me') {
      return ruta.fulfill({ json: usuario });
    }
    if (url.pathname === '/api/v1/inventario/cierre') {
      ultimoMes = url.searchParams.get('mes') ?? '';
      return ruta.fulfill({ json: cierre(ultimoMes) });
    }
    if (url.pathname === '/api/v1/catalogos/moneda/') {
      return ruta.fulfill({ json: [
        { id: 1, nombre: 'Peso colombiano', codigo: 'COP', simbolo: '$', activo: true },
        { id: 2, nombre: 'Dólar', codigo: 'USD', simbolo: 'US$', activo: true },
      ] });
    }
    return ruta.fulfill({
      json: [],
      headers: { 'X-Total-Count': '0' },
    });
  });
  return { mesActual: () => ultimoMes };
}

test('el tab Cierre de inventario muestra el desglose, ambos valores y avisos', async ({ page }) => {
  const { mesActual } = await preparar(page);
  await page.goto('/inventario');
  await page.getByRole('button', { name: 'Cierre de inventario' }).click();

  await expect(page.getByRole('heading', { name: 'Cierre de inventario' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'COLCHONES' }).first()).toBeVisible();
  await expect(page.getByText('NEVERAS', { exact: true })).toBeVisible();

  // Nombre, stock, costo unitario y los dos valores del producto.
  await expect(page.getByText(`COLCHON ${mesActual()}`)).toBeVisible();
  await expect(page.getByText('sin costo', { exact: true })).toBeVisible();
  await expect(page.getByText('Total USD · 3 unidades')).toBeVisible();
  await expect(page.getByText('Total COP · 1 unidades')).toBeVisible();
  await expect(page.getByText(/diferencia entre el kardex y el stock actual/)).toBeVisible();

  // Cambiar de mes vuelve a consultar y pinta el cierre de ese mes.
  await page.locator('input[type="month"]').fill('2026-11');
  await expect.poll(() => mesActual()).toBe('2026-11');
  await expect(page.getByText('COLCHON 2026-11')).toBeVisible();
});

test('el informe mensual incluye el cierre de inventario y sus totales en el vistazo', async ({ page }) => {
  await preparar(page);

  const ventas = {
    contado: 1000, credito: 0, extraordinarias: 0, devoluciones: 0, descuentos: 0,
    total_ventas_netas: 1000, cantidad_contado: 1, cantidad_credito: 0, cantidad_tasa_pendiente: 0,
  };
  const gastos = {
    operativos: [], administrativos: [], financieros: [], impuestos: [], produccion: [],
    total_gastos_operativos: 0, total_gastos_administrativos: 0, total_financieros: 0,
    total_impuestos: 0, total_gastos_produccion: 0, total_gastos: 0,
  };
  const estado = {
    ventas, inventarios_iniciales: [], total_inventarios_iniciales: 0,
    compras: { contado: 0, credito: 0, total_compras_brutas: 0, total_mercancia: 0 },
    inventarios_finales: [], total_inventarios_finales: 0,
    compras_netas: 0, utilidad_bruta: 1000, gastos, utilidad_periodo: 1000,
    moneda: 'USD', costos_pendientes: 0, corte_registrado: false,
  };
  const fila = {
    moneda: 'USD', ingresos: 0, egresos: 0, disponible: 1000, saldo_inicial: 0,
    ajustes: 0, traspasos_entrada: 0, traspasos_salida: 0, vendido: 1000,
    cobrado: 1000, gastos_registrados: 0, por_cobrar: 0, por_pagar: 0, utilidad: 1000,
  };
  const informe = {
    mes: '2026-12', desde: '2026-12-01', hasta: '2026-12-05', en_curso: true,
    control_interno_ingresos: {
      lineas: [],
      totales: { precio_costo: 0, utilidad: 1000, precio_venta: 1000, precio_venta_en_base: 1000, descuentos: 0 },
      totales_por_moneda: [],
    },
    resumen: { ingresos: 0, egresos: 0, disponible: 1000, por_moneda: [fila] },
    estado_resultados: estado,
    pendientes_de_pago: { lineas: [], total_pendiente: 0, total_pendiente_por_moneda: [] },
    saldos_caja: [], estado_resultados_por_moneda: [estado],
    cierre_inventario: cierre('2026-12'),
    gastos_por_clasificacion: [], cuentas_por_pagar: [], comparacion: null,
  };
  // Rutas registradas después de preparar() tienen prioridad.
  await page.route('**/api/v1/reports/informe-mensual**', (ruta) => ruta.fulfill({ json: informe }));

  await page.goto('/reportes');
  await expect(page.getByRole('heading', { name: 'Cierre de inventario' })).toBeVisible();
  await expect(page.getByText('Inventario a costo')).toBeVisible();
  await expect(page.getByText('Inventario a venta')).toBeVisible();
  await expect(page.getByText('NEVERAS', { exact: true })).toBeVisible();
  await expect(page.getByText(/diferencia entre el kardex y el stock actual/)).toBeVisible();
});
