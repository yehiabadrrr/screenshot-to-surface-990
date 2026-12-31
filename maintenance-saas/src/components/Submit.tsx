'use client';
// A submit button that can't be pressed twice, and can ask "are you sure?" first.
import type { ReactNode } from 'react';
import { useFormStatus } from 'react-dom';

export function Submit({ children, className, confirm, name, value }: { children: ReactNode; className?: string; confirm?: string; name?: string; value?: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className={className}
      name={name}
      value={value}
      disabled={pending}
      onClick={(event) => {
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
    >
      {children}
    </button>
  );
}
