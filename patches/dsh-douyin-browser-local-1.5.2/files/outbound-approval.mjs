// Fail-closed, one-time owner approval for background Douyin writes.
//
// DSH's ctx.approval.request is tied to an open Agent turn. A background
// watcher has no open turn, so this module routes through the same DSH
// user-questions approval card instead. The provider is installed by
// dsh-plugin.mjs; without it every write is refused.

let provider = null;

export function setOutboundApprovalProvider(next) {
  if (next !== null && typeof next !== 'function') throw new TypeError('outbound approval provider must be a function');
  provider = next;
  return () => { if (provider === next) provider = null; };
}

/**
 * @param {object} proposal
 * @param {{signal?: AbortSignal}=} options
 * @returns {Promise<{outcome: 'allowed-once'|'rejected'|'timed-out'|'cancelled'|'unavailable', message?: string}>}
 */
export async function requestOutboundApproval(proposal, { signal } = {}) {
  if (typeof provider !== 'function') {
    return { outcome: 'unavailable', message: '未接入主人发送前一次性确认，已阻止本次发送。' };
  }
  try {
    const result = await provider(proposal, { ...(signal ? { signal } : {}) });
    const outcome = typeof result === 'string' ? result : result?.outcome;
    if (['allowed-once', 'rejected', 'timed-out', 'cancelled', 'unavailable'].includes(outcome)) {
      return typeof result === 'object' && result !== null ? { ...result, outcome } : { outcome };
    }
    return { outcome: 'unavailable', message: '审批结果无法确认，已阻止本次发送。' };
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') return { outcome: 'cancelled', message: String(error?.message || '发送前确认已取消') };
    if (error?.code === 'ASK_TIMED_OUT') return { outcome: 'timed-out', message: '主人未在时限内确认，未发送。' };
    return { outcome: 'unavailable', message: String(error?.message || error) };
  }
}
