import type { ToolResult } from '@yuri/shared-types';
import type { SpecialistService } from './service';
import { specialistRightsNeed, type ApprovalNeed } from '../approvals';
import { levelSupport } from './validate';

export interface YuriSpecialistToolsDeps {
  svc: SpecialistService;
  approvals: {
    ask(req: ApprovalNeed): Promise<'yes' | 'no' | 'timeout' | 'no_window'>;
  };
  speak?: (line: string) => void;
}

const idOf = (args: Record<string, unknown>) => String(args.id ?? '').trim();
const given = (v: unknown) =>
  v !== undefined &&
  v !== null &&
  v !== '' &&
  !(typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length === 0);

function ok(name: string, result: unknown): ToolResult {
  return { id: crypto.randomUUID(), name, success: true, result };
}

function err(name: string, error: string): ToolResult {
  return { id: crypto.randomUUID(), name, success: false, error };
}

export function makeYuriSpecialistTools(d: YuriSpecialistToolsDeps) {
  const { svc, approvals, speak } = d;

  return {
    async create(input: unknown, reason: string): Promise<ToolResult> {
      try {
        const inp = (input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {}) as Record<string, unknown>;
        const name = String(inp.name ?? '').trim();
        const agent = inp.agent ? String(inp.agent) : 'claude';
        const requestedPermission = inp.permission ? String(inp.permission) : undefined;

        // Default permission is readonly (or ask if readonly not supported)
        let permission = requestedPermission;
        if (!permission) {
          // Check agent facts to decide default
          const agents = await (svc as any).agents();
          const facts = agents.find((a: any) => a.agent === agent);
          const support = levelSupport(facts);
          permission = support.readonly.ok ? 'readonly' : 'ask';
        }

        let downgraded = false;
        if (permission === 'edits') {
          const folders = Array.isArray(inp.folders) ? inp.folders.map(String) : [];
          const need = specialistRightsNeed(name, folders);
          const answer = await approvals.ask(need);
          if (answer !== 'yes') {
            const agents = await (svc as any).agents();
            const facts = agents.find((a: any) => a.agent === agent);
            const support = levelSupport(facts);
            permission = support.readonly.ok ? 'readonly' : 'ask';
            downgraded = true;
          }
        }

        const toCreate = {
          ...inp,
          name,
          agent,
          permission,
        };

        const res = await svc.create(toCreate, 'yuri', reason || 'created');
        if (!res.ok) {
          const firstErr = Object.values(res.errors)[0] || 'Could not create specialist';
          return err('create_specialist', firstErr);
        }

        const spec = res.specialist;
        const msg = `Done — Yuri created the ${spec.name} (${spec.agent}, ${spec.permission})${downgraded ? ' (rights not confirmed, saved as ' + spec.permission + ')' : ''}. Tell the user in one sentence.`;
        speak?.(`I've created the ${spec.name}.`);
        return ok('create_specialist', msg);
      } catch (e: any) {
        return err('create_specialist', String(e?.message ?? e));
      }
    },

    async update(
      id: string | undefined,
      name: string | undefined,
      patch: unknown,
      reason: string,
    ): Promise<ToolResult> {
      try {
        let specialist = id ? svc.get(id) : undefined;
        if (!specialist && name) {
          specialist = svc.byName(name) ?? undefined;
        }
        if (!specialist && id) {
          // Try id as name if not found by id
          specialist = svc.byName(id) ?? undefined;
        }
        if (!specialist) {
          return err('update_specialist', `I don't have a specialist called "${id || name}".`);
        }

        const p = (patch && typeof patch === 'object' && !Array.isArray(patch) ? { ...patch } : {}) as Record<string, unknown>;
        const clean: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(p)) {
          if (given(v)) clean[k] = v;
        }

        let downgraded = false;
        if (clean.permission === 'edits' && specialist.permission !== 'edits') {
          const folders = Array.isArray(clean.folders)
            ? clean.folders.map(String)
            : specialist.folders;
          const need = specialistRightsNeed(specialist.name, folders);
          const answer = await approvals.ask(need);
          if (answer !== 'yes') {
            delete clean.permission; // keep existing level
            downgraded = true;
          }
        }

        const res = await svc.update(specialist.id, clean, 'yuri', reason || 'updated');
        if (!res.ok) {
          const firstErr = Object.values(res.errors)[0] || 'Could not update specialist';
          return err('update_specialist', firstErr);
        }

        const updated = res.specialist;
        const msg = `Done — Yuri changed the ${updated.name}: ${reason || 'updated'}${downgraded ? ' (edits permission not confirmed, kept at ' + updated.permission + ')' : ''}. Tell the user in one sentence.`;
        speak?.(`I've updated the ${updated.name}.`);
        return ok('update_specialist', msg);
      } catch (e: any) {
        return err('update_specialist', String(e?.message ?? e));
      }
    },

    async retire(idOrName: string, reason: string): Promise<ToolResult> {
      try {
        let specialist = svc.get(idOrName);
        if (!specialist) {
          specialist = svc.byName(idOrName);
        }
        if (!specialist) {
          return err('retire_specialist', `I don't have a specialist called "${idOrName}".`);
        }

        const okDisabled = svc.setEnabled(specialist.id, false, 'yuri');
        if (!okDisabled) {
          return err('retire_specialist', `Could not retire ${specialist.name}.`);
        }

        const msg = `Done — Yuri retired the ${specialist.name}. Tell the user in one sentence.`;
        speak?.(`I've retired the ${specialist.name}.`);
        return ok('retire_specialist', msg);
      } catch (e: any) {
        return err('retire_specialist', String(e?.message ?? e));
      }
    },
  };
}
