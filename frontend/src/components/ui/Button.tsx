import React, { type ButtonHTMLAttributes, type ReactNode, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'outline' | 'danger' | 'ghost' | 'gold-subtle';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ReactNode;
  iconPosition?: 'left' | 'right';
  loading?: boolean;
  children: ReactNode;
}

const variantClass: Record<Variant, string> = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  outline: 'btn-outline',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
  'gold-subtle': 'btn-gold-subtle',
};

const sizeClass: Record<Size, string> = {
  sm: 'px-3.5 py-1.5 rounded-xl text-xs gap-1.5',
  md: 'px-5 py-2.5 rounded-xl text-sm gap-2',
  lg: 'px-6 py-3 rounded-xl text-base gap-2.5',
};

export default function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  type = 'button',
  icon,
  iconPosition = 'left',
  loading = false,
  disabled,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  // Candado de doble clic: si la acción devuelve una promesa, el botón se
  // deshabilita hasta que termine. Es la red de seguridad global para los
  // formularios financieros (cobros, movimientos, pagos...) donde un doble
  // clic accidental creaba transacciones repetidas.
  const ejecutandoRef = useRef(false);
  const [ejecutando, setEjecutando] = useState(false);

  const manejarClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!onClick || ejecutandoRef.current) return;
    const resultado = onClick(event) as unknown;
    if (resultado && typeof (resultado as { then?: unknown }).then === 'function') {
      ejecutandoRef.current = true;
      setEjecutando(true);
      try {
        await (resultado as Promise<unknown>);
      } finally {
        ejecutandoRef.current = false;
        setEjecutando(false);
      }
    }
  };

  const isDisabled = disabled || loading || ejecutando;

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={ejecutando || undefined}
      onClick={onClick ? manejarClick : undefined}
      className={`btn ${variantClass[variant]} ${sizeClass[size]} ${className}`}
      {...rest}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin text-current" />
      ) : (
        icon && iconPosition === 'left' && <span className="inline-flex shrink-0">{icon}</span>
      )}

      <span>{children}</span>

      {!loading && icon && iconPosition === 'right' && (
        <span className="inline-flex shrink-0">{icon}</span>
      )}
    </button>
  );
}
