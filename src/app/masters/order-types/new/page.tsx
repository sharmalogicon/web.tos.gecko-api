"use client";
import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/lib/auth/session';
import { RIGHTS } from '@/lib/auth/rights';
import { AccessPending } from '@/components/ui/AccessPending';
import { ApiError } from '@/lib/api/problem';
import { useCommercialVocabulary } from '@/lib/api/charge-codes';
import {
  NO_RULES, createOrderType, replaceCharges, replaceSteps, ruleErrors, useOrderTypeVocabulary,
  type OrderTypeRules,
} from '@/lib/api/order-types';
import { OrderTypeForm, EMPTY_ORDER_TYPE, orderTypeErrors, requestFromOrderType, type OrderTypeFormValue } from '../_components/OrderTypeForm';
import { StepsEditor, blankStep, requestFromSteps, stepErrors, type StepRow } from '../_components/StepsEditor';
import { ChargesTables } from '../_components/ChargesTables';
import { RulesEditor } from '../_components/RulesPanel';
import { chargeRowErrors, requestFromCharges, type ChargeRow } from '../_components/charge-rows';
import { ErrorBanner } from '@/components/ui/ErrorBanner';

/**
 * New order type: its fields, its gate steps, and the charges it raises — saved
 * as three calls (POST, PUT …/movements, PUT …/charges), each at the rowVersion
 * the previous one returned. If a later part is refused, what was saved stays
 * saved: the page remembers it and retries only the rest, so nothing is created
 * twice.
 *
 * Replaces the old 4-step wizard, whose hard-coded movement / charge / EDI
 * catalogs and save-that-went-nowhere had nothing behind them.
 */

const PAGE: React.CSSProperties = { maxWidth: 'var(--gecko-container-max)', margin: '0 auto' };

interface Progress { code: string; rowVersion: string; stepsSaved: boolean }

export default function NewOrderTypePage() {
  const router = useRouter();
  const { toast } = useToast();
  const { can, permissionsReady } = useSession();
  // New = .create AND .save; the new order type's steps are sent with .rules
  // (PUT …/movements) and its charges with .charges (PUT …/charges).
  const canManage = can(RIGHTS.orderType.create) && can(RIGHTS.orderType.save) && can(RIGHTS.orderType.rules);
  const canCharges = can(RIGHTS.orderType.charges);
  const { data: vocabulary, error: vocabularyError } = useOrderTypeVocabulary();
  const { data: commercial, error: commercialError } = useCommercialVocabulary();

  const [form, setForm] = useState<OrderTypeFormValue>(EMPTY_ORDER_TYPE);
  const [steps, setSteps] = useState<StepRow[]>(() => [blankStep(), blankStep()]);
  const [charges, setCharges] = useState<ChargeRow[]>([]);
  const [rules, setRules] = useState<OrderTypeRules>(() => ({ ...NO_RULES, releaseGradeCodes: [] }));
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);

  const stepCodes = steps.map(s => s.movementCode).filter(Boolean);
  const headerErrors = submitted ? orderTypeErrors(form) : {};
  const stepRowErrors = submitted ? stepErrors(steps) : {};
  const chargeErrors = submitted ? chargeRowErrors(charges, stepCodes) : {};
  // Walk-in is locked on this page, so its half of ruleErrors can never fire here.
  const ruleFormErrors = submitted ? ruleErrors(rules, steps.length, false) : {};

  const save = async () => {
    setSubmitted(true);
    if ([orderTypeErrors(form), stepErrors(steps), chargeRowErrors(charges, stepCodes), ruleErrors(rules, steps.length, false)]
      .some(e => Object.keys(e).length > 0)) return;
    setSaving(true);
    setApiError(null);
    let p = progress;
    try {
      if (!p) {
        // `rules` rides along with the POST. Walk-in is always false here (the
        // panel locks it), so the API has nothing it cannot yet validate.
        const created = await createOrderType({ ...requestFromOrderType(form), rules });
        p = { code: created.orderType.orderTypeCode, rowVersion: created.orderType.rowVersion, stepsSaved: false };
        setProgress(p);
      }
      if (!p.stepsSaved) {
        const withSteps = await replaceSteps(p.code, requestFromSteps(steps), p.rowVersion);
        p = { ...p, rowVersion: withSteps.orderType.rowVersion, stepsSaved: true };
        setProgress(p);
      }
      if (charges.length > 0) await replaceCharges(p.code, requestFromCharges(charges), p.rowVersion);
      toast({ variant: 'success', title: 'Order type created', message: `${p.code} · ${form.descriptionEn}` });
      router.push('/masters/order-types');
    } catch (e) {
      setApiError(e instanceof ApiError ? e : new ApiError(0, 'Could not reach the Gecko API.'));
      setSaving(false);
    }
  };

  const header = (
    <nav className="gecko-breadcrumb" aria-label="Breadcrumb">
      <Link href="/masters" className="gecko-breadcrumb-item">Master Data</Link>
      <span className="gecko-breadcrumb-sep" />
      <Link href="/masters/order-types" className="gecko-breadcrumb-item">Order Types</Link>
      <span className="gecko-breadcrumb-sep" />
      <span className="gecko-breadcrumb-current">New</span>
    </nav>
  );

  if (!canManage && !permissionsReady) return <AccessPending />;
  if (!canManage) {
    return (
      <div className="gecko-stack gecko-stack-xl" style={PAGE}>
        {header}
        <div role="alert" className="gecko-alert gecko-alert-warning">
          Creating order types needs the rights to create, save and set the steps of order types (mdm.order_type.create, .save and .rules).
        </div>
      </div>
    );
  }
  if (!vocabulary || !commercial) {
    const failed = vocabularyError ?? commercialError;
    return (
      <div className="gecko-stack gecko-stack-xl" style={PAGE}>
        {header}
        {failed ? <ErrorBanner error={failed} /> : <div className="gecko-cell-meta">Loading…</div>}
      </div>
    );
  }

  const locked = progress !== null;

  return (
    <div className="gecko-stack gecko-stack-xl" style={PAGE}>
      {header}
      <div>
        <h1 className="gecko-page-title">New order type</h1>
        <div className="gecko-page-subtitle gecko-mt-1">
          What the depot is asked to do: the gate steps a box walks, the checks at each step, and the charges it raises.
        </div>
      </div>

      {progress && (
        <div role="status" className="gecko-alert gecko-alert-info gecko-row">
          <Icon name="check" size={16} />
          <span>
            {progress.code} was created{progress.stepsSaved ? ' with its steps' : ''}. Fix what was refused below and save again — the saved part is kept.
          </span>
        </div>
      )}
      <ErrorBanner
        error={apiError}
        detail={apiError && Object.keys(apiError.fieldErrors).length > 0
          ? 'Some values were refused — see the marked fields and rows.'
          : undefined}
      />

      <div className="gecko-card gecko-card-padded gecko-stack gecko-stack-md">
        <div className="gecko-form-section-title">Order type</div>
        <OrderTypeForm value={form} onChange={setForm} vocabulary={vocabulary} localErrors={headerErrors}
          apiError={locked ? null : apiError} mode={locked ? 'edit' : 'create'} />
      </div>

      <div className="gecko-card gecko-card-padded gecko-stack gecko-stack-md">
        <div>
          <div className="gecko-form-section-title">Gate steps</div>
          <div className="gecko-form-section-desc">Walked in this order. Each step is a movement, with the checks the gate enforces at that step.</div>
        </div>
        {progress?.stepsSaved
          ? <div className="gecko-cell-meta">Saved: {stepCodes.join(' → ')}. Change them later from the order type.</div>
          : <StepsEditor rows={steps} onChange={setSteps} vocabulary={vocabulary} localErrors={stepRowErrors} apiError={apiError} requiresVesselSchedule={form.requiresVesselSchedule} />}
      </div>

      <div className="gecko-card gecko-card-padded gecko-stack gecko-stack-md">
        <div>
          <div className="gecko-form-section-title">Rules</div>
          <div className="gecko-form-section-desc">
            What the gate does with a truck on this order type. Every one of these is optional — left alone, the gate
            behaves exactly as it does for every other order type.
          </div>
        </div>
        <RulesEditor value={rules} onChange={setRules} steps={[]} vocabulary={vocabulary}
          localErrors={ruleFormErrors} apiError={locked ? null : apiError} walkInLocked />
      </div>

      <div className="gecko-card gecko-card-padded gecko-stack gecko-stack-md">
        <div>
          <div className="gecko-form-section-title">Charges raised</div>
          <div className="gecko-form-section-desc">Optional. Who pays and when — the price comes from the tariff.</div>
        </div>
        <ChargesTables rows={charges} onChange={rows => setCharges(rows)} stepCodes={stepCodes}
          vocabulary={vocabulary} commercial={commercial} selectedStep={null} canManage={!saving && canCharges}
          busy={saving} errors={chargeErrors} />
      </div>

      {/* WHICH OF THE THREE CALLS WAS REFUSED, beside the button that sent
          them. The banner at the top of the page is two screens up by the time
          the charges are filled in, and "it did nothing" is what a clerk
          reports when a refusal lands where they are not looking. The order
          type itself is already saved by then, which is the part worth
          saying out loud: pressing Save again sends only what is left. */}
      {apiError && (
        <div role="alert" className="gecko-alert gecko-alert-error gecko-row">
          <Icon name="alertCircle" size={16} />
          <span>
            {!progress
              ? `The order type was refused. ${apiError.explanation ?? apiError.message}`
              : !progress.stepsSaved
                ? `${progress.code} is saved; its GATE STEPS were refused. ${apiError.explanation ?? apiError.message} Fix the rows above and save again — only the steps and charges are sent.`
                : `${progress.code} is saved with its steps; its CHARGES were refused. ${apiError.explanation ?? apiError.message} Fix them above and save again.`}
          </span>
        </div>
      )}

      <div className="gecko-row gecko-row-right">
        <Link href="/masters/order-types" className="gecko-btn gecko-btn-outline">Cancel</Link>
        <button className="gecko-btn gecko-btn-primary" onClick={save} disabled={saving}>
          <Icon name="save" size={16} /> {saving ? 'Saving…' : locked ? 'Save the rest' : 'Create order type'}
        </button>
      </div>
    </div>
  );
}
