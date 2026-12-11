"use client";
import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/Toast';
import { apiGet } from '@/lib/api/client';
import type { Paged } from '@/lib/api/use-api';

/**
 * A booking known only by its number. A pick-up names its order, not the
 * booking's id, so the id is looked up when the clerk clicks — not for every
 * row on every refresh.
 */
export function BookingLink({ orderNo }: { orderNo: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const found = await apiGet<Paged<{ bookingId: string; orderNo: string }>>(
        `/api/tos/bookings?Search=${encodeURIComponent(orderNo)}&PageSize=5`);
      const hit = found.items.find(b => b.orderNo === orderNo);
      if (hit) router.push(`/bookings/${hit.bookingId}`);
      else toast.toast({ variant: 'warning', title: 'Booking not found', message: orderNo });
    } catch {
      toast.toast({ variant: 'danger', title: 'Booking not opened', message: 'Could not reach the Gecko API.' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="gecko-link gecko-link-button gecko-text-mono" disabled={busy} onClick={() => void go()}>
      {orderNo}
    </button>
  );
}
