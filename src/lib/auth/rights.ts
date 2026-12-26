/**
 * ONE RIGHT PER BUTTON (owner 2026-12-26).
 *
 * The API checks one right per button instead of the old "manage" rights, and
 * every role was given the new rights matching what it could already do, so
 * nobody gains or loses a button (identity scripts 70, 75, 76, 77). Every
 * screen asks for its buttons from here, never by a string of its own.
 *
 * The rules a screen follows:
 *  - A button shows only when the user holds its right: `canAt(right, branchId)`
 *    on depot data (bookings, gate, yard, billing, gate hours, seal series,
 *    holidays, yards), `can(right)` elsewhere.
 *  - New = `.create` AND `.save`. Edit opens the form on `.edit`; its Save needs
 *    `.save`. Without `.save` the form opens read-only with READ_ONLY_NOTE.
 *  - While the profile loads, the normal loading state — never "needs
 *    permission" (`permissionsReady`, see AccessPending).
 *  - "screen only" rights are not checked by the API: the screen must hide the
 *    button itself.
 *
 * The OLD codes (`*.manage`, `tos.booking.cancel`, `revenue.charge.override`,
 * `mdm.party.create` …) stay in the catalogue for hosts on older builds and are
 * no longer checked here, with two exceptions kept on purpose: tax codes,
 * movements and service types (`mdm.commercial.manage`), and registering or
 * deleting a container in the equipment pool (`mdm.equipment.manage`).
 */

/** Without `.save` a form opens read-only and says so, in these words. */
export const READ_ONLY_NOTE = 'You can view this but not save it.';

/** The five standard rights of a page: View, New, Edit, Save, Delete. */
const crud = <P extends string>(p: P) => ({
  view: `${p}.view`, create: `${p}.create`, edit: `${p}.edit`, save: `${p}.save`, delete: `${p}.delete`,
}) as const;

export const RIGHTS = {
  booking: {
    view: 'tos.booking.view',
    create: 'tos.booking.create',
    edit: 'tos.booking.edit',
    save: 'tos.booking.save',
    clone: 'tos.booking.clone',
    changeType: 'tos.booking.change_type',
    close: 'tos.booking.close',
    delete: 'tos.booking.delete',
    containerAdd: 'tos.booking.container.add',
    containerEdit: 'tos.booking.container.edit',
    containerDelete: 'tos.booking.container.delete',
    containerTransfer: 'tos.booking.container.transfer',
    /** Allow late gate-in / after cut-off, and revoke it. */
    cutoffOverride: 'tos.cutoff.override',
    /** screen only */
    print: 'tos.booking.print',
  },
  gate: {
    view: 'tos.gate.view',
    /** Save gate-in, add drop-off / pick-up, damage, photo. */
    create: 'tos.gate.create',
    /** Save gate-out. */
    outCreate: 'tos.gate.out.create',
    depart: 'tos.gate.depart',
    backdate: 'tos.gate.backdate',
    override: 'tos.gate.override',
    skipPower: 'tos.gate.skip_power',
    holdRelease: 'tos.gate.hold.release',
    pickupCancel: 'tos.gate.pickup.cancel',
    /** Correct an EIR: open (`correct`) and store (`correctSave`). */
    correct: 'tos.gate.correct',
    correctSave: 'tos.gate.correct.save',
    void: 'tos.gate.void',
    truckEdit: 'tos.gate.truck.edit',
    photoDelete: 'tos.gate.photo.delete',
    print: 'tos.gate.print',
    /** screen only */
    export: 'tos.gate.export',
    truckinDelete: 'tos.gate.truckin.delete',
  },
  container: {
    /** screen only */
    view: 'tos.container.view',
    edit: 'tos.container.edit',
    save: 'tos.container.save',
    renumber: 'tos.container.renumber',
    condition: 'tos.container.condition',
    emr: 'tos.container.emr',
  },
  yard: {
    /** screen only */
    stockView: 'tos.yard.stock.view',
    /** screen only */
    stockExport: 'tos.yard.stock.export',
    /** screen only */
    mapView: 'tos.yard.map.view',
    move: 'tos.yard.move',
    /** screen only */
    jobView: 'tos.yard.job.view',
    jobCreate: 'tos.yard.job.create',
    jobWork: 'tos.yard.job.work',
    jobCancel: 'tos.yard.job.cancel',
    /** screen only */
    checkView: 'tos.yard.check.view',
    checkCreate: 'tos.yard.check.create',
    checkClose: 'tos.yard.check.close',
    /** screen only */
    checkExport: 'tos.yard.check.export',
    /** screen only */
    machineView: 'tos.yard.machine.view',
    machineCreate: 'tos.yard.machine.create',
    machineEdit: 'tos.yard.machine.edit',
    machineSave: 'tos.yard.machine.save',
  },
  reefer: {
    view: 'tos.reefer.view',
    plugIn: 'tos.reefer.plug_in',
    plugOut: 'tos.reefer.plug_out',
    edit: 'tos.reefer.edit',
    save: 'tos.reefer.save',
    delete: 'tos.reefer.delete',
  },
  hold: {
    view: 'tos.hold.view',
    apply: 'tos.hold.apply',
    releaseOperations: 'tos.hold.release.operations',
    releaseLine: 'tos.hold.release.line',
    releaseFinance: 'tos.hold.release.finance',
  },
  vesselCall: {
    view: 'tos.vessel.view',
    create: 'tos.vessel.call.create',
    edit: 'tos.vessel.call.edit',
    save: 'tos.vessel.call.save',
    actuals: 'tos.vessel.call.actuals',
    cancel: 'tos.vessel.call.cancel',
    import: 'tos.vessel.call.import',
  },
  /** screen only */
  dashboardView: 'tos.dashboard.view',
  charge: {
    view: 'revenue.charge.view',
    /** screen only */
    statementPrint: 'revenue.statement.print',
    vas: 'revenue.charge.vas',
    manual: 'revenue.charge.manual',
    price: 'revenue.charge.price',
    lock: 'revenue.charge.lock',
    regenerate: 'revenue.charge.regenerate',
    waive: 'revenue.charge.waive',
    unwaive: 'revenue.charge.unwaive',
  },
  unbilled: {
    /** screen only */
    view: 'revenue.unbilled.view',
    export: 'revenue.unbilled.export',
  },
  cash: {
    collect: 'revenue.cash.collect',
    drawer: 'revenue.drawer.manage',
  },
  receipt: {
    /** screen only */
    view: 'revenue.receipt.view',
    print: 'revenue.receipt.print',
    split: 'revenue.receipt.split',
    void: 'revenue.receipt.void',
  },
  invoice: {
    /** screen only */
    view: 'revenue.invoice.view',
    issue: 'revenue.invoice.issue',
    print: 'revenue.invoice.print',
    /** screen only */
    export: 'revenue.invoice.export',
    void: 'revenue.invoice.void',
  },
  tariff: {
    view: 'revenue.tariff.view',
    /** New, copy, revise. */
    create: 'revenue.tariff.create',
    /** Edit a DRAFT. */
    edit: 'revenue.tariff.edit',
    save: 'revenue.tariff.save',
    submit: 'revenue.tariff.submit',
    editApproved: 'revenue.tariff.edit_approved',
    delete: 'revenue.tariff.delete',
    approve: 'revenue.tariff.approve',
    export: 'revenue.tariff.export',
  },
  import: {
    /** Import from Excel; multi-customer upload and preview. */
    manage: 'revenue.import.manage',
    /** Multi-customer Confirm, alone (replaces import + approve). */
    confirm: 'revenue.import.confirm',
  },
  adhoc: {
    /** screen only */
    view: 'revenue.adhoc.view',
    /** screen only */
    export: 'revenue.adhoc.export',
  },
  customer: {
    ...crud('mdm.customer'),
    /** Payment term, credit days, credit limit, tier, withholding tax. */
    credit: 'mdm.customer.credit',
    contact: 'mdm.customer.contact',
  },
  line: { view: 'mdm.line.view', create: 'mdm.line.create', edit: 'mdm.line.edit', save: 'mdm.line.save' },
  vessel: crud('mdm.vessel'),
  containerType: crud('mdm.container_type'),
  orderType: {
    ...crud('mdm.order_type'),
    rules: 'mdm.order_type.rules',
    charges: 'mdm.order_type.charges',
  },
  chargeCode: crud('mdm.charge_code'),
  haulierTerm: crud('mdm.haulier_term'),
  seal: crud('mdm.seal'),
  port: crud('mdm.port'),
  commodity: crud('mdm.commodity'),
  location: crud('mdm.location'),
  holdCode: crud('mdm.hold_code'),
  /** Reference Codes: code lists and mappings tabs. */
  reference: crud('mdm.reference'),
  /** Reference Codes: grades, conditions and survey tabs. */
  equipmentCode: crud('mdm.equipment_code'),
  holiday: crud('mdm.holiday'),
  setting: {
    view: 'mdm.setting.view', edit: 'mdm.setting.edit', save: 'mdm.setting.save',
    /** Number series: new, edit, delete. */
    numberSeries: 'mdm.number_series.manage',
  },
  gateHours: crud('mdm.gate_hours'),
  /** Yard zones & blocks, yards. */
  yardLayout: crud('mdm.yard'),
  user: {
    view: 'admin.user.view',
    create: 'admin.user.create',
    edit: 'admin.user.edit',
    save: 'admin.user.save',
    disable: 'admin.user.disable',
    resetPassword: 'admin.user.reset_password',
    assignRole: 'admin.user.assign_role',
    delete: 'admin.user.delete',
  },
  role: {
    /** screen only */
    view: 'admin.role.view',
    create: 'admin.role.create',
    edit: 'admin.role.edit',
    save: 'admin.role.save',
    reset: 'admin.role.reset',
    delete: 'admin.role.delete',
  },
  auditView: 'admin.audit.view',
  /**
   * The two places that stay on an OLD code on purpose: tax codes, movements and
   * service types; and registering or deleting a container in the equipment pool.
   */
  legacy: {
    commercialManage: 'mdm.commercial.manage',
    equipmentManage: 'mdm.equipment.manage',
  },
} as const;
