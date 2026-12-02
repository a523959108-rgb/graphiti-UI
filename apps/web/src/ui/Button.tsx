import type { ButtonHTMLAttributes } from "react";

type ButtonVariant = "primary" | "secondary" | "text";

export function Button({
  variant = "primary",
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  loading?: boolean;
}) {
  const variantClass = variant === "primary" ? "btn" : variant === "secondary" ? "btn btn-ghost" : "btn btn-text";
  return (
    <button
      {...rest}
      type={type}
      className={[variantClass, loading ? "is-loading" : "", className].filter(Boolean).join(" ")}
      disabled={disabled || loading}
      aria-busy={loading ? true : undefined}
    >
      {children}
    </button>
  );
}
