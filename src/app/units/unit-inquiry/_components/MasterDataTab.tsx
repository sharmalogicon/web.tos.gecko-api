"use client";
import React, { useMemo, useState } from 'react';
import { WhenDenied } from '@/components/ui/AccessPending';
import { Icon } from '@/components/ui/Icon';
import { Field, FormGrid } from '@/components/ui/FormGrid';
import { useToast } from '@/components/ui/Toast';
import { useApiList } from '@/lib/api/use-api';
import { ApiError } from '@/lib/api/problem';
import { PartyPicker } from '@/components/ui/PartyPicker';
import { type EquipmentType } from '@/lib/api/equipment-types';
import {
  MATERIALS, OWNERSHIP_TYPES, REGISTRY_STATUSES,
  billedAtOtherSize, billedDocumentHref, fromRegistry, isDirty, localErrors, requestFrom, saveRegistry,
  type BilledAtOtherSize, type MasterForm, type RegistryRow,
} from '@/lib/api/container-master';
import { RenumberDialog, renumberSummary } from './RenumberDialog';
import { formatContainerNo } from '@/lib/api/tos';
import { formatDateTime } from '@/lib/format';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import Link from 'next/link';
import { type CorrectNumberBlock } from '@/lib/api/container-story';
import { READ_ONLY_NOTE } from '@/lib/auth/rights';

/** What a size change does, said under the field and in the confirm (KORAKIT hotfix 2026-12-16). */
const SIZE_CHANGE_NOTE = 'Saving changes the size everywhere: the box in the yard, its gate-in EIR and its open bookings. '
  + 'Issued receipts and invoices keep the old size.';

/**
 * CONTAINER MASTER — the registry row a clerk edits (Vector's "Container
 * Information" and "Fix Port Details", bound).
 *
 * The fixed ports are the same PUT and the same rowVersion, but they have their
 * own tab (owner 2026-10-12), so this form sends the port list back UNCHANGED
 * rather than dropping it: the PUT replaces the whole row, and a field left out
 * is a field cleared.
 *
 * The fields on the right of the desktop screen — agent, yard location, current
 * status — are NOT here. In Gecko those belong to the STAY, not the box: the
 * same container comes in for one line this month and another next. They are
 * shown read-only on the Overview tab, where they can say which stay they came
 * from.
 *
 * The box's CONDITION and EMR remarks are not here either, for the same reason:
 * they belong to the open stay and are written by their own endpoints. They are
 * the YardStatePanel, directly below this on the tab.
 */

export function MasterDataTab({
  containerNo, registry, registryError, canView, canEdit, canSave, canRenumber, canCorrectNumber, correctNumberBlock,
  onSaved, onRenumberBlocked, onRenumbered, inYard, onSizeChanged,
}: {
  /** The box is standing in the yard (open stay): a size change asks first. */
  inYard: boolean;
  /**
   * The size changed. The server changed it everywhere — the yard stay, the
   * gate-in EIR, the open bookings — so the whole story is re-read, not just
   * the registry row.
   */
  onSizeChanged: () => void;
  containerNo: string;
  registry: RegistryRow | null;
  registryError: number | null;
  canView: boolean;
  /** `tos.container.edit`: open the details for editing. */
  canEdit: boolean;
  /** `tos.container.save`: store them. Edit without Save opens read-only with READ_ONLY_NOTE. */
  canSave: boolean;
  /** `tos.container.renumber`: the Correct button beside the number. */
  canRenumber: boolean;
  /** From the story: the API's word on whether the number may be corrected now. */
  canCorrectNumber: boolean;
  correctNumberBlock: CorrectNumberBlock | null;
  onSaved: () => void;
  /** The renumber was refused because of where the box is: re-read the story. */
  onRenumberBlocked: () => void;
  /** The number changed: the page follows it, because the old one now 404s. */
  onRenumbered: (newContainerNo: string) => void;
}) {
  if (!canView) return <WhenDenied fallback={<div className="gecko-cell-meta">Loading…</div>}><div className="gecko-cell-meta">You do not have access to the container registry.</div></WhenDenied>;
  if (registryError === 404) {
    return (
      <div className="gecko-alert gecko-alert-info">
        <Icon name="info" size={18} />
        <div>
          <strong>Not in the container registry</strong>
          <div>
            {formatContainerNo(containerNo)} has been handled at the gate without a master-data record. That is normal
            for another line&apos;s equipment. Register it from Masters → Containers to give it an owner, a type and
            fixed ports.
          </div>
        </div>
      </div>
    );
  }
  if (!registry) {
    return <div className="gecko-cell-meta">{registryError ? 'The registry could not be read.' : 'Reading the registry…'}</div>;
  }
  return (
    <MasterForm_ registry={registry} canEdit={canEdit && canSave}
      readOnlyNote={canEdit && !canSave ? READ_ONLY_NOTE : 'Read-only — you cannot edit container details.'}
      canRenumber={canRenumber}
      canCorrectNumber={canCorrectNumber} correctNumberBlock={correctNumberBlock}
      onSaved={onSaved} onRenumberBlocked={onRenumberBlocked} onRenumbered={onRenumbered}
      inYard={inYard} onSizeChanged={onSizeChanged} />
  );
}

function MasterForm_({
  registry, canEdit, readOnlyNote, canRenumber, canCorrectNumber, correctNumberBlock, onSaved, onRenumberBlocked, onRenumbered,
  inYard, onSizeChanged,
}: {
  /** Editable: holds both edit and save. */
  registry: RegistryRow; canEdit: boolean;
  /** What a read-only form says about itself. */
  readOnlyNote: string;
  canRenumber: boolean;
  inYard: boolean;
  onSizeChanged: () => void;
  canCorrectNumber: boolean;
  correctNumberBlock: CorrectNumberBlock | null;
  onSaved: () => void;
  onRenumberBlocked: () => void;
  onRenumbered: (newContainerNo: string) => void;
}) {
  const { toast } = useToast();
  /**
   * The row the form started from. It follows the prop, so a save (which
   * re-reads) leaves the form clean, and a 409 re-read leaves the clerk's edits
   * on screen to apply again rather than silently discarding them.
   */
  const original = useMemo(() => fromRegistry(registry), [registry]);
  const [form, setForm] = useState<MasterForm>(original);
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const [renumbering, setRenumbering] = useState(false);
  const [confirmSize, setConfirmSize] = useState(false);
  /** The size is billed on a receipt / invoice that must be voided first. The form keeps what was typed. */
  const [billed, setBilled] = useState<BilledAtOtherSize | null>(null);

  const types = useApiList<EquipmentType>('/api/master/equipment-types?pageSize=200&isActive=true');

  const set = <K extends keyof MasterForm>(key: K, value: MasterForm[K]) =>
    setForm(f => ({ ...f, [key]: value }));

  const errors = localErrors(form);
  const dirty = isDirty(form, original);
  const shown = (key: keyof MasterForm) => (submitted ? errors[key] : undefined)
    ?? (failure?.forField(key) ?? undefined);

  const typeCodeOf = (id: string) => types.data?.find(t => t.equipmentTypeId === id)?.typeCode ?? null;
  const sizeChanged = form.equipmentTypeId !== original.equipmentTypeId;
  const oldType = typeCodeOf(original.equipmentTypeId) ?? 'not recorded';
  const newType = typeCodeOf(form.equipmentTypeId) ?? 'not recorded';

  /** Save — but a size change on a box in the yard asks first: it changes the yard, the EIR and the bookings. */
  const askThenSave = () => {
    setSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    if (sizeChanged && inYard) { setConfirmSize(true); return; }
    void save();
  };

  const save = async () => {
    setConfirmSize(false);
    setSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    setSaving(true);
    setFailure(null);
    try {
      await saveRegistry(registry.containerNo, requestFrom(form, registry.rowVersion));
      toast({ variant: 'success', title: 'Container saved', message: formatContainerNo(registry.containerNo) });
      setSubmitted(false);
      if (sizeChanged) onSizeChanged(); else onSaved();
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.');
      // Not a row-version conflict: nothing changed, and the size stays until the
      // document is voided. Say which document, and do not re-read the form away.
      const block = billedAtOtherSize(err);
      if (block) { setBilled(block); return; }
      setFailure(err);
      // A 409 means somebody else saved first; re-reading is the only way forward.
      if (err.status === 409) onSaved();
    } finally {
      setSaving(false);
    }
  };

  const reeferType = types.data?.find(t => t.equipmentTypeId === form.equipmentTypeId)?.isReefer ?? false;

  return (
    <div className="gecko-stack gecko-cm-stack">

      {failure?.status !== 400 && (
        <ErrorBanner
          error={failure}
          note={failure?.status === 409 ? 'The record was re-read; apply your change again.' : undefined}
        />
      )}

      {/* ── identity ─────────────────────────────────────────────────────── */}
      <section className="gecko-cm-section">
        <div className="gecko-cm-section-head">
          <div className="gecko-eyebrow">Container information</div>
          {!canEdit && <span className="gecko-cm-readonly">{readOnlyNote}</span>}
        </div>

        <FormGrid columns={3}>
          {/* The API decides whether the number may be corrected now; when it
              may not, its sentence replaces the help text so the clerk knows why
              the button is dead. */}
          <Field label="Container no"
            helper={!canCorrectNumber && correctNumberBlock
              ? (
                <span className="gecko-cm-blocked" role="status">
                  <Icon name="lock" size={13} />
                  <span>{correctNumberBlock.message}</span>
                </span>
              )
              :"Not an ordinary field: correcting it moves the box's whole history with it."}>
            <div className="gecko-cm-locked">
              <input className="gecko-input gecko-mono" value={formatContainerNo(registry.containerNo)} readOnly disabled />
              {/* Its own right (tos.container.renumber), apart from editing the details. */}
              {canRenumber && (
                <button type="button" className="gecko-btn gecko-btn-outline gecko-btn-sm"
                  disabled={!canCorrectNumber || saving}
                  title={!canCorrectNumber ? (correctNumberBlock?.message ?? 'The number cannot be corrected now')
                    : 'Correct a mis-keyed number'}
                  onClick={() => setRenumbering(true)}>
                  <Icon name="edit" size={13} /> Correct
                </button>
              )}
            </div>
          </Field>

          <Field label="Size · type" error={shown('equipmentTypeId')}
            helper={types.error ? 'The equipment types could not be read.'
              : sizeChanged ? <span className="gecko-field-hint gecko-cm-size-hint">{SIZE_CHANGE_NOTE}</span> : undefined}>
            <select className="gecko-select" value={form.equipmentTypeId} disabled={!canEdit}
              onChange={e => set('equipmentTypeId', e.target.value)}>
              <option value="">— not recorded —</option>
              {(types.data ?? []).map(t => (
                <option key={t.equipmentTypeId} value={t.equipmentTypeId}>
                  {t.typeCode} · {t.descriptionEn}
                </option>
              ))}
            </select>
          </Field>

          <Field label="ISO code" error={shown('isoCode')}
            helper="ISO 6346 size-type, e.g. 45G1. Must be one the chosen type answers to.">
            <input className="gecko-input gecko-mono" value={form.isoCode} disabled={!canEdit} maxLength={4}
              placeholder="45G1" onChange={e => set('isoCode', e.target.value.toUpperCase())} />
          </Field>

          <Field label="Hire mode" required error={shown('ownershipType')}>
            <select className="gecko-select" value={form.ownershipType} disabled={!canEdit}
              onChange={e => set('ownershipType', e.target.value)}>
              {OWNERSHIP_TYPES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </Field>

          <Field label="Owner" error={shown('ownerCode')}>
            <PartyPicker role="SHIPPING_LINE" value={form.ownerCode || null} disabled={!canEdit} nameFirst
              placeholder="Search the owner…"
              onChange={(code, party) => setForm(f => ({
                ...f, ownerCode: code ?? '', ownerPartyId: party?.partyId ?? '',
              }))} />
          </Field>

          <Field label="Lessor" required={form.ownershipType === 'LEASED'} error={shown('lessorCode')}
            helper={form.ownershipType !== 'LEASED' ? 'Only a leased box has a lessor.' : undefined}>
            <PartyPicker role="SHIPPING_LINE" value={form.lessorCode || null} nameFirst
              disabled={!canEdit || form.ownershipType !== 'LEASED'}
              placeholder="Search the lessor…"
              onChange={(code, party) => setForm(f => ({
                ...f, lessorCode: code ?? '', lessorPartyId: party?.partyId ?? '',
              }))} />
          </Field>

          <Field label="Material" error={shown('material')}>
            <select className="gecko-select" value={form.material} disabled={!canEdit}
              onChange={e => set('material', e.target.value)}>
              {MATERIALS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
          </Field>

          <Field label="Tare weight (kg)" error={shown('tareWeightKg')}>
            <input className="gecko-input gecko-input-money" value={form.tareWeightKg} disabled={!canEdit}
              inputMode="decimal" onChange={e => set('tareWeightKg', e.target.value)} />
          </Field>

          <Field label="Max gross (kg)" error={shown('maxGrossKg')}>
            <input className="gecko-input gecko-input-money" value={form.maxGrossKg} disabled={!canEdit}
              inputMode="decimal" onChange={e => set('maxGrossKg', e.target.value)} />
          </Field>

          <Field label="Registry status" required error={shown('status')}
            helper="The box's life — not where it is standing and not its condition.">
            <select className="gecko-select" value={form.status} disabled={!canEdit}
              onChange={e => set('status', e.target.value)}>
              {REGISTRY_STATUSES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>

          <Field label="Manufacturer" error={shown('manufacturer')}>
            <input className="gecko-input" value={form.manufacturer} disabled={!canEdit} maxLength={100}
              onChange={e => set('manufacturer', e.target.value)} />
          </Field>

          <Field label="Manufactured" error={shown('manufactureDate')}>
            <input type="date" className="gecko-input" value={form.manufactureDate} disabled={!canEdit}
              onChange={e => set('manufactureDate', e.target.value)} />
          </Field>

          <Field label="CSC plate ref" error={shown('cscPlateRef')}>
            <input className="gecko-input gecko-mono" value={form.cscPlateRef} disabled={!canEdit} maxLength={50}
              onChange={e => set('cscPlateRef', e.target.value)} />
          </Field>

          <Field label="ACEP ref" error={shown('acepRef')}>
            <input className="gecko-input gecko-mono" value={form.acepRef} disabled={!canEdit} maxLength={50}
              onChange={e => set('acepRef', e.target.value)} />
          </Field>

          <Field label="Next examination" error={shown('nextExaminationDate')}>
            <input type="date" className="gecko-input" value={form.nextExaminationDate} disabled={!canEdit}
              onChange={e => set('nextExaminationDate', e.target.value)} />
          </Field>

          {reeferType && (
            <>
              <Field label="Reefer unit make" error={shown('reeferUnitMake')}>
                <input className="gecko-input" value={form.reeferUnitMake} disabled={!canEdit} maxLength={40}
                  onChange={e => set('reeferUnitMake', e.target.value)} />
              </Field>
              <Field label="Reefer unit model" error={shown('reeferUnitModel')}>
                <input className="gecko-input" value={form.reeferUnitModel} disabled={!canEdit} maxLength={40}
                  onChange={e => set('reeferUnitModel', e.target.value)} />
              </Field>
            </>
          )}

          {/* About the BOX, not about this visit \u2014 what is wrong with it today
              is the EMR note below. */}
          <Field label="Remarks" full error={shown('remarks')}
            helper="About the container itself. For what is wrong with it on this visit, use the EMR remarks below.">
            <textarea className="gecko-textarea" rows={2} value={form.remarks} disabled={!canEdit} maxLength={1000}
              onChange={e => set('remarks', e.target.value)} />
          </Field>
        </FormGrid>

        {/* Vector's footer. The names are the API's resolved ones, so this
            reads "Created by Natthaphon" and not a GUID. */}
        <div className="gecko-cm-stamps">
          <span>
            Created {registry.createdAt ? formatDateTime(registry.createdAt) : '\u2014'}
            {registry.createdByName && <> by <strong>{registry.createdByName}</strong></>}
          </span>
          <span>
            Modified {registry.updatedAt ? formatDateTime(registry.updatedAt) : '\u2014'}
            {registry.updatedByName && <> by <strong>{registry.updatedByName}</strong></>}
          </span>
        </div>
      </section>

      {/* ── save ─────────────────────────────────────────────────────────── */}
      {canEdit && (
        <div className="gecko-cm-save">
          <div className="gecko-cell-meta">
            {dirty ? 'Unsaved changes.' : 'Nothing changed.'}
            {registry.updatedAt && <> Last modified {formatDateTime(registry.updatedAt)}.</>}
          </div>
          <div className="gecko-cm-save-actions">
            <button type="button" className="gecko-btn gecko-btn-ghost gecko-btn-sm"
              disabled={!dirty || saving}
              onClick={() => { setForm(original); setSubmitted(false); setFailure(null); }}>
              Discard
            </button>
            <button type="button" className="gecko-btn gecko-btn-primary gecko-btn-sm"
              disabled={!dirty || saving} onClick={askThenSave}>
              {saving ? <><span className="gecko-spinner gecko-spinner-sm" /> Saving…</> : <><Icon name="save" size={14} /> Save</>}
            </button>
          </div>
        </div>
      )}

      {billed && (
        <Modal isOpen onClose={() => setBilled(null)} size="md" title={`Void ${billed.documentNo} first`}
          footer={
            <>
              {billedDocumentHref(billed) && (
                <Link href={billedDocumentHref(billed)!} className="gecko-btn gecko-btn-outline gecko-btn-sm">
                  <Icon name="fileText" size={13} /> Open {billed.documentNo}
                </Link>
              )}
              <button type="button" className="gecko-btn gecko-btn-primary gecko-btn-sm" onClick={() => setBilled(null)}>Close</button>
            </>
          }>
          <div className="gecko-stack">
            <div>{billed.detail}</div>
            <div className="gecko-cell-meta">
              The size stays {billed.billedType ?? 'as billed'} until {billed.documentNo} is voided.
            </div>
          </div>
        </Modal>
      )}

      <ConfirmDialog
        isOpen={confirmSize}
        onClose={() => setConfirmSize(false)}
        onConfirm={() => void save()}
        variant="warning"
        title={`Change size from ${oldType} to ${newType}?`}
        message={SIZE_CHANGE_NOTE}
        confirmLabel="Change size"
        cancelLabel="Cancel"
      />

      {renumbering && (
        <RenumberDialog
          containerNo={registry.containerNo}
          rowVersion={registry.rowVersion}
          onClose={() => setRenumbering(false)}
          onBlocked={onRenumberBlocked}
          onDone={result => {
            setRenumbering(false);
            toast({
              variant: 'success',
              title: `${formatContainerNo(result.oldContainerNo)} is now ${formatContainerNo(result.newContainerNo)}`,
              message: renumberSummary(result),
            });
            onRenumbered(result.newContainerNo);
          }} />
      )}

    </div>
  );
}
