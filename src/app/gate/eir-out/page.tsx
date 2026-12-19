"use client";
import { Suspense } from 'react';
import { GateOutForm } from './_components/GateOutForm';

/** Gate Out — one truck, one box, on its way out. `?visit=` opens it on that truck. */
export default function GateOutPage() {
  return (
    <Suspense fallback={<div className="gecko-card gecko-card-padded gecko-dash-placeholder">Loading…</div>}>
      <GateOutForm />
    </Suspense>
  );
}
