import { createHash } from 'node:crypto';
import request from 'supertest';
import type { Harness } from './harness';

/**
 * Signing a contract under migration 0035 (specification 11 §9.1, §16): its
 * required documents are recorded, and a second commercial administrator,
 * named as an approver in the capacities the contract's authority needs,
 * records their approvals. Shared by the suites that sign contracts.
 */
export const COUNSEL_ID = '99999999-0000-0000-0000-0000000000a7';
export const COUNSEL_SUB = 'staff|counsel';
const as = (t: string) => ({ Authorization: `Bearer ${t}` });

/** A commercial administrator who approves (never the recorder), in every capacity, granted by the harness's super administrator. */
export async function addApprover(h: Harness, o: { id?: string; sub?: string; name?: string; capacities?: string[] } = {}) {
  const id = o.id ?? COUNSEL_ID;
  await h.admin.query(`INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status)
    VALUES ($1, $2, $3, 'human', 'commercial_admin', 'active') ON CONFLICT (id) DO NOTHING`, [id, o.sub ?? COUNSEL_SUB, o.name ?? 'Counsel']);
  const http = () => request(h.app.getHttpServer());
  const admin = await h.staffToken('staff|admin');
  for (const capacity of o.capacities ?? ['commercial', 'legal', 'executive', 'security', 'board']) {
    await http().post('/api/v1/global/approver-capacities').set(as(admin))
      .send({ operator_id: id, capacity, title: `Head of ${capacity}`, reason: 'Named approver for the test' }).expect((r) => { if (r.status !== 201) throw new Error(JSON.stringify(r.body)); });
  }
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/** Records the documents still missing (as the recorder) and the approvals still unmet (as the approver); then the contract can be signed. */
export async function makeSignable(h: Harness, contractId: string, recorder: string, approverSub = COUNSEL_SUB) {
  const http = () => request(h.app.getHttpServer());
  let lc = (await http().get(`/api/v1/global/contracts/${contractId}/lifecycle`).set(as(recorder)).expect(200)).body.data;
  for (const t of lc.missing_documents.signature as string[]) {
    await http().post(`/api/v1/global/contracts/${contractId}/documents`).set(as(recorder))
      .send({ document_type: t, storage_key: `records/${contractId}/${t}.pdf`, content_sha256: sha(`${contractId}:${t}`), reason: 'Signed copy filed' }).expect(201);
  }
  lc = (await http().get(`/api/v1/global/contracts/${contractId}/lifecycle`).set(as(recorder)).expect(200)).body.data;
  const approver = await h.staffToken(approverSub);
  for (const capacity of new Set((lc.approval.unmet as { capacity: string }[]).map((u) => u.capacity))) {
    await http().post(`/api/v1/global/contracts/${contractId}/approvals`).set(as(approver))
      .send({ capacity, decision: 'approved', ...(capacity === 'board' ? { decision_reference: 'Board resolution 1' } : {}) }).expect(201);
  }
  return (await http().get(`/api/v1/global/contracts/${contractId}/lifecycle`).set(as(recorder)).expect(200)).body.data;
}
