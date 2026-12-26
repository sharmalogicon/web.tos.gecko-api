"use client";
import React, { useState } from 'react';
import { Icon } from '@/components/ui/Icon';
import { AccessPending } from '@/components/ui/AccessPending';
import { RIGHTS } from '@/lib/auth/rights';
import { useSession } from '@/lib/auth/session';
import { CodeListsTab } from './_components/CodeListsTab';
import { MappingsTab } from './_components/MappingsTab';
import { ComponentsTab, DamageCodesTab, DamageLocationsTab, RepairCodesTab } from './_components/SurveyTabs';
import { ConditionsTab, GradesTab, MovementsTab, ServiceTypesTab, TaxCodesTab } from './_components/MasterTabs';

/**
 * LIVE against gecko_master — the small masters, one tab each (decision B), all
 * on the same editable table:
 *   grades, conditions             equipment.container_grade / _condition
 *   movements, service types, tax  commercial.movement / service_type / tax_code
 *   code lists                     lookup.code_list_value + the tenant's overrides
 *   mappings                       config.code_mapping
 *
 * The mock's lifecycle (DRAFT / DEPRECATED), usage counts, "modified by",
 * facility scope and SMDG / EDIFACT / customs columns are gone: nothing in the
 * API backs them. Active is the lifecycle; history is in SQL system versioning.
 */

type TabId = 'grades' | 'conditions' | 'movements' | 'services' | 'tax' | 'damage' | 'repair' | 'locations' | 'components' | 'codes' | 'mappings';

/**
 * `view`: the right a tab is shown on (one right per button) — grades,
 * conditions and survey on mdm.equipment_code.view, code lists and mappings on
 * mdm.reference.view. Movements, service types and tax codes have no view right
 * of their own (they stay on mdm.commercial.manage to change) and always show.
 */
const TABS: { id: TabId; label: string; icon: string; view: string | null; render: () => React.ReactNode }[] = [
  { id: 'grades', label: 'Grades', icon: 'box', view: RIGHTS.equipmentCode.view, render: () => <GradesTab /> },
  { id: 'conditions', label: 'Conditions', icon: 'tool', view: RIGHTS.equipmentCode.view, render: () => <ConditionsTab /> },
  { id: 'movements', label: 'Movements', icon: 'transferH', view: null, render: () => <MovementsTab /> },
  { id: 'services', label: 'Service types', icon: 'layers', view: null, render: () => <ServiceTypesTab /> },
  { id: 'tax', label: 'Tax codes', icon: 'percent', view: null, render: () => <TaxCodesTab /> },
  { id: 'damage', label: 'Damage codes', icon: 'warning', view: RIGHTS.equipmentCode.view, render: () => <DamageCodesTab /> },
  { id: 'repair', label: 'Repair codes', icon: 'tool', view: RIGHTS.equipmentCode.view, render: () => <RepairCodesTab /> },
  { id: 'locations', label: 'Damage locations', icon: 'mapPin', view: RIGHTS.equipmentCode.view, render: () => <DamageLocationsTab /> },
  { id: 'components', label: 'Components', icon: 'layers', view: RIGHTS.equipmentCode.view, render: () => <ComponentsTab /> },
  { id: 'codes', label: 'Code lists', icon: 'database', view: RIGHTS.reference.view, render: () => <CodeListsTab /> },
  { id: 'mappings', label: 'Mappings', icon: 'copy', view: RIGHTS.reference.view, render: () => <MappingsTab /> },
];

export default function LookupsPage() {
  const { can, permissionsReady } = useSession();
  const [tab, setTab] = useState<TabId>('grades');
  const tabs = TABS.filter(t => t.view === null || can(t.view));
  // A tab the user cannot view falls back to the first one they can.
  const current = tabs.find(t => t.id === tab) ?? tabs[0];

  return (
    <div className="gecko-stack gecko-stack-xl" style={{ maxWidth: 'var(--gecko-container-max)', margin: '0 auto' }}>
      <div className="gecko-page-actions">
        <div className="gecko-page-actions-left">
          <h1 className="gecko-page-title">Lookups</h1>
          <div className="gecko-page-subtitle gecko-mt-1">
            The small masters the yard, the gate and billing branch on — and the code lists and mappings that translate outside codes into ours.
          </div>
        </div>
      </div>

      <div className="gecko-tabs" role="tablist">
        {tabs.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={`gecko-tab ${tab === t.id ? 'gecko-tab-active' : ''}`} onClick={() => setTab(t.id)}>
            <Icon name={t.icon} size={13} /> {t.label}
          </button>
        ))}
      </div>

      {/* keyed: each tab mounts fresh, so an edit in progress never leaks into another master */}
      {permissionsReady
        ? <div key={current.id} role="tabpanel">{current.render()}</div>
        : <AccessPending />}
    </div>
  );
}
