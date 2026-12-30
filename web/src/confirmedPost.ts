type Review = { title: string; lines: string[]; token: string };

function review(plan: Review): Promise<string> {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'ui-dialog w-[min(92vw,32rem)]';
    dialog.setAttribute('aria-labelledby', 'action-title');
    const heading = document.createElement('h2');
    heading.id = 'action-title';
    heading.className = 'mb-3 text-lg font-semibold';
    heading.textContent = `Confirm ${plan.title}?`;
    dialog.append(heading);
    for (const line of plan.lines) {
      const row = document.createElement('p');
      row.className = 'mb-2 break-words text-sm text-slate-200';
      row.textContent = line;
      dialog.append(row);
    }
    const hint = document.createElement('p');
    hint.className = 'my-4 text-xs text-slate-400';
    hint.textContent = 'Announce only asks pilots to land and disconnect. Run the action again when ready.';
    dialog.append(hint);
    const actions = document.createElement('div');
    actions.className = 'flex flex-wrap justify-end gap-2';
    for (const [choice, label, color] of [
      ['cancel', 'Cancel', 'bg-slate-800'], ['announce', 'Announce only', 'bg-sky-800'], ['confirm', 'Confirm', 'bg-red-700'],
    ]) {
      const button = document.createElement('button');
      button.textContent = label;
      button.className = `rounded-lg px-3 py-2 text-sm font-medium hover:brightness-125 ${color}`;
      button.onclick = () => dialog.close(choice);
      actions.append(button);
    }
    dialog.append(actions);
    dialog.onclose = () => {
      dialog.remove();
      resolve(dialog.returnValue);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}

export async function confirmedPost(url: string, init: RequestInit) {
  try {
    const response = await fetch(url, init);
    if (response.status !== 409) return response;
    const { confirmation } = await response.clone().json();
    if (!confirmation) return response;
    const choice = await review(confirmation);
    if (choice !== 'confirm' && choice !== 'announce') {
      return Response.json({ ok: true, cancelled: true, detail: 'Cancelled' });
    }
    return await fetch(url, { ...init, body: JSON.stringify({
      ...JSON.parse(String(init.body || '{}')), confirmationToken: confirmation.token, announceOnly: choice === 'announce',
    }) });
  } catch {
    return Response.json({ ok: false, detail: 'Request failed. Check server status before retrying.' }, { status: 503 });
  }
}
