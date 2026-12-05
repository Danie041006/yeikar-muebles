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

const cuenta = {
  metodo_caja: {
    id: 1,
    nombre: 'Caja de prueba',
    codigo: 'CAJA',
    activo: true,
    orden: 1,
    moneda_id: 1,
    moneda_codigo: 'COP',
    moneda_simbolo: '$',
  },
  saldo_por_moneda: [{ moneda_id: 1, codigo: 'COP', simbolo: '$', monto: 100000 }],
};

async function preparar(page: Page) {
  let posts = 0;
  await page.addInitScript(() => {
    localStorage.setItem('token', 'qa-interceptada-sin-credenciales');
    localStorage.setItem('yeikar_pin_omitido_1', '1');
  });
  await page.route('**/api/**', async (ruta) => {
    const url = new URL(ruta.request().url());
    const path = url.pathname;

    if (path === '/api/auth/me') return ruta.fulfill({ json: usuario });
    if (path === '/api/v1/cuenta/resumen') return ruta.fulfill({ json: [cuenta] });
    if (path === '/api/v1/cuenta/movimientos') return ruta.fulfill({ json: [] });
    if (path === '/api/v1/catalogos/moneda/') {
      return ruta.fulfill({ json: [
        { id: 1, codigo: 'COP', nombre: 'Peso colombiano', simbolo: '$', activo: true },
      ] });
    }
    if (path === '/api/v1/prestamo/pendientes') return ruta.fulfill({ json: [] });
    if (path === '/api/v1/prestamo/resumen') {
      return ruta.fulfill({ json: { personas_con_saldo: 0, por_moneda: [], por_persona: [] } });
    }
    if (path === '/api/v1/cuenta/libro') {
      return ruta.fulfill({ json: {
        cuenta_id: 1, cuenta_nombre: 'Caja de prueba', moneda_codigo: 'COP',
        fecha_desde: '2026-12-01', fecha_hasta: '2026-12-05',
        saldo_inicial: 0, total_ingresos: 0, total_egresos: 0, saldo_final: 0,
        filas: [], clasificaciones: [],
      } });
    }
    if (ruta.request().method() === 'POST' && path === '/api/v1/cuenta/1/movimiento') {
      posts += 1;
      // Simula la latencia del VPS: el usuario alcanza a dar varios clics.
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return ruta.fulfill({ json: {
        id: 1, metodo_caja_id: 1, fecha: '2026-12-05', tipo: 'ENTRADA',
        monto: 1000, moneda_id: 1, moneda: { id: 1, codigo: 'COP', nombre: 'Peso', simbolo: '$' },
        persona_entidad: null, concepto: 'Prueba doble clic', created_at: '2026-12-05T12:00:00',
      } });
    }
    return ruta.fulfill({ json: [], headers: { 'X-Total-Count': '0' } });
  });
  return { posts: () => posts };
}

test('un doble clic en Guardar Movimiento solo crea un movimiento', async ({ page }) => {
  const { posts } = await preparar(page);
  await page.goto('/cuentas');
  await page.getByRole('button', { name: 'Cuentas y saldos' }).click();

  await expect(page.getByText('Caja de prueba')).toBeVisible();
  await page.getByRole('button', { name: '+ Movimiento' }).click();
  await expect(page.getByText('Registrar Movimiento')).toBeVisible();

  const monto = page.locator('input[inputmode="decimal"]').first();
  await monto.fill('1000');

  const guardar = page.getByRole('button', { name: 'Guardar Movimiento' });
  // Dos clics en rápida sucesión: el segundo debe quedar bloqueado por el
  // candado del botón y por el estado guardando del formulario.
  await guardar.dblclick();

  await page.waitForTimeout(1600);
  expect(posts(), 'solo debe registrarse un POST').toBe(1);
});
