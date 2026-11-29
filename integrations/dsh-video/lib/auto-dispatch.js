import routing from './auto-routing.cjs';
import work from './auto-work.cjs';
import intent from './auto-role.cjs';

// Offline source seam, never registered as a plugin. All four hooks are native
// control-plane methods, never model tools. describeTurn returns validated
// role/child/read scopes. inventory returns trusted chooseAutoRoutes options.
// The host retains all output and owns identity, permissions and cancellation.
// authorizeExact must atomically reserve the shared turn budget and mint a
// single-use permit bound to this exact attempt. dispatchExact must consume /
// revalidate it without substituting a model, account, scope or billing route.
// Its result is native metadata, NOT a parsed provider/model response. Only
// positively known not-started, no-output failures authorize another attempt.
export function createAutoDispatcher(host) {
  return async function dispatch(turn) {
    try {
      const described = await host.describeTurn(turn);
      const role = described.role ?? (described.directHuman === true && described.child === false && typeof described.directTask === 'string' ? intent.classifyAutoRole(described.directTask) : undefined);
      const meta = { ...described, role };
      const { scouts } = work.planAutoWork(meta);
      const scopes = scouts.length ? scouts : [null];
      const badDomains = new Set();
      let terminal = null;

      async function item(scope) {
        const models = [];
        const finish = status => ({status, models});
        try {
          // New inventory per alternative; native auth is still required after
          // selection. A fixed ladder and visited set bound each work item.
          for (;;) {
            const facts = await host.inventory(turn, scope);
            if (terminal) return finish(terminal);
            const id = routing.chooseAutoRoutes(meta.role, facts).find(candidate =>
              !models.includes(candidate) && !badDomains.has(facts.available.get(candidate).domain));
            if (!id) return finish('exhausted');
            const route = facts.available.get(id);
            const attempt = Object.freeze({turn, id, role:meta.role, scope,
              child:meta.child === true || scope !== null, domain:route.domain, billing:route.billing});
            models.push(id);
            const grant = await host.authorizeExact(attempt);
            if (grant?.kind === 'budget-exhausted') return finish(terminal = 'exhausted');
            if (grant?.kind !== 'authorized' || !grant.permit) return finish(terminal = 'denied');
            // A grant already reserved by a concurrent item can run. The host
            // must reject any stale grant (e.g. user cancellation) on consume.
            const result = await host.dispatchExact(grant.permit, attempt);
            if (result?.kind === 'completed') return finish('completed');
            if (result?.kind !== 'unavailable' || result.phase !== 'not-started' || result.output !== false)
              return finish('stopped');
            if (result.scope === 'domain') badDomains.add(attempt.domain);
            else if (result.scope !== 'model') return finish('stopped');
          }
        } catch { return finish('stopped'); }
      }

      const items = await Promise.all(scopes.map(item));
      return {status: items.find(i => i.status !== 'completed')?.status ?? 'completed', items};
    } catch { return {status:'stopped', items:[]}; }
  };
}
