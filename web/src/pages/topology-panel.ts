// The Network Topology page's detail panel: what a selected device shows, and
// the cabling picker. Split out of topology.ts; it reads and writes the page's
// shared state (TopoState) and reaches the rest of the page through `deps`.

import { looksLikeSwOS, switchForNeighbor } from '../swos-switches';
import { openSwitchForm } from './switch-form';
import { openDeviceModal } from './devices-modal';
import { esc, el as byId, fmtMbps } from '../dom';
import type { TopoClient } from '../gen/payloads';
import { glyph, typeLabel } from './topology';
import type { TopoState, TopoNode, Rate } from './topology';
import { t } from '../i18n';

export function topoPanel(st: TopoState, deps: {
  rateFor(iface: string): Rate | null;
  selectNode(key: string | null): void;
  savePins(): void;
}): { renderPanel(): void } {
  // ── detail panel ──────────────────────────────────────────────────────────

  function row(k: string, v: unknown): string {
    if (v === undefined || v === null || v === '') return '';
    return '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>';
  }

  /** The name of the device this one sits behind. */
  function parentName(n: TopoNode): string {
    if (!st.data) return '';
    if (n.kind !== 'core' && n.parent === 'core') return st.data.nodes[0]?.name || '';
    if (n.kind === 'core' || !n.parent) return '';
    for (const m of st.data.nodes) if (m.key === n.parent) return m.name || n.parent;
    return n.parent;
  }

  function statusVar(n: TopoNode): string {
    if (n.kind === 'core') return '--accent-rx';
    if (n.status === 'up') return '--accent-ok';
    if (n.status === 'warn') return '--accent-warn';
    if (n.status === 'down') return '--accent-err';
    return '--text-muted';
  }



  function renderClientPanel(panel: HTMLElement, n: TopoClient): void {
    panel.innerHTML =
      '<div class="topo-panel-hdr" style="color:var(' +
        (n.type === 'wifi-client' ? '--accent-rx' : '--accent-tx') + ')">' +
        '<svg viewBox="0 0 24 24">' + glyph(n.type === 'wifi-client' ? 'ap' : 'station') + '</svg>' +
        '<span class="topo-panel-name">' + esc(n.name || n.mac) + '</span>' +
        '<button class="topo-panel-close" id="topoPanelClose" aria-label="' + esc(t('common.close')) + '">&times;</button>' +
      '</div>' +
      '<div class="topo-badges"><span class="pill pill-muted">' +
        esc(n.type === 'wifi-client' ? t('pages.networkTopology.wifiClient') : t('pages.networkTopology.wiredClient')) + '</span>' +
        (n.vlanNames || []).map((v) => '<span class="pill pill-alt">' + esc(v) + '</span>').join('') +
        // Say plainly when the attachment was DEDUCED from a shared port rather
        // than observed, so a wrong guess is visible rather than silent.
        (n.attrib === 'port'
          ? '<span class="pill pill-warn" title="' + esc(t('pages.networkTopology.deducedTip')) + '">' +
            esc(t('pages.networkTopology.inferred')) + '</span>'
          : '') +
      '</div>' +
      '<dl class="topo-kv">' +
        row('IPv4', n.ip) + row('MAC', n.mac) +
        row('VLAN', (n.vlanNames || []).join(', ')) +
        row(t('pages.networkTopology.connectedTo'), parentName(n) || t('pages.networkTopology.thisRouter')) +
        row(t('pages.networkTopology.via'), n.port) + row('SSID', n.ssid) +
        row(t('pages.networkTopology.signal'), n.signal ? n.signal + ' dBm' : '') +
        row(t('common.uptime'), n.uptime) +
      '</dl>';
  }

  /**
   * The picker: every infrastructure node this one could hang off.
   *
   * CLIENTS ARE NOT OFFERED. A client is a leaf the graph attributes to whatever
   * it is associated with; hanging a switch off a laptop is not a shape this
   * models, and offering it would be offering a pin that reads as nonsense.
   */
  function pinPicker(key: string): string {
    const rows = (st.data?.nodes || [])
      .filter((m) => m.kind === 'neighbor' && m.key !== key)
      .map((m) => ({ key: m.key, name: m.name || m.key }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const cur = st.pins[key] || '';
    const opt = (v: string, label: string): string =>
      '<option value="' + esc(v) + '"' + (cur === v ? ' selected' : '') + '>' +
      esc(label) + '</option>';
    return '<div class="topo-panel-sec">' + esc(t('pages.networkTopology.cabling')) + '</div>' +
      '<div class="topo-pin">' +
        '<select class="sform-input sform-sm" id="topoPinSel" aria-label="' + esc(t('pages.networkTopology.hangsOff')) + '">' +
          opt('', t('pages.networkTopology.workItOut', { parent: parentName(
            (st.data?.nodes || []).find((m) => m.key === key)!) || t('pages.networkTopology.directlyAttached') })) +
          opt('core', t('pages.networkTopology.directlyToRouter')) +
          rows.map((r) => opt(r.key, t('pages.networkTopology.behind', { name: r.name }))).join('') +
        '</select>' +
        (st.pins[key]
          ? '<div class="topo-pin-note">' + esc(t('pages.networkTopology.pinnedByHand')) +
            (st.pinsEnabled ? '' : ' ' + esc(t('pages.networkTopology.pinsOff'))) +
            '</div>'
          : '<div class="topo-pin-note">' + esc(t('pages.networkTopology.pinHelp')) + '</div>') +
        pinPortBtn(key) +
      '</div>';
  }

  /**
   * Everything sharing this device's port, which is the shape a dumb switch
   * leaves behind.
   *
   * A SwOS box forwards the discovery protocols and answers no API, so the map
   * gets one flat row of devices on one port with the switch among them, and
   * nothing readable says which of them is behind it. Pinning them one at a
   * time is the same knowledge typed six times.
   */
  function portSiblings(key: string): TopoNode[] {
    const me = (st.data?.nodes || []).find((m) => m.key === key);
    const port = (me && 'port' in me ? me.port : '') || '';
    if (!port) return [];
    return (st.data?.nodes || []).filter((m) =>
      m.kind === 'neighbor' && m.key !== key && 'port' in m && m.port === port);
  }

  function pinPortBtn(key: string): string {
    const sib = portSiblings(key);
    if (!sib.length) return '';
    const me = (st.data?.nodes || []).find((m) => m.key === key);
    const port = (me && 'port' in me ? me.port : '') || '';
    const allMine = sib.every((m) => st.pins[m.key] === key);
    return '<button class="sbtn sbtn-outline topo-pin-port" id="topoPinPort" type="button">' +
      esc(allMine
        ? t('pages.networkTopology.putBack', { count: sib.length })
        : t('pages.networkTopology.everythingElse', { port, count: sib.length })) +
      '</button>';
  }

  function wirePinPortBtn(key: string): void {
    byId('topoPinPort')?.addEventListener('click', () => {
      const sib = portSiblings(key);
      if (!sib.length) return;
      const allMine = sib.every((m) => st.pins[m.key] === key);
      sib.forEach((m) => {
        if (allMine) delete st.pins[m.key];
        else st.pins[m.key] = key;
      });
      deps.savePins();
    });
  }

  function wirePinPicker(key: string): void {
    const selEl = byId<HTMLSelectElement>('topoPinSel');
    if (!selEl) return;
    selEl.addEventListener('change', () => {
      const v = selEl.value;
      if (v) st.pins[key] = v; else delete st.pins[key];
      deps.savePins();
    });
  }

  function renderPanel(): void {
    const panel = byId('topoPanel');
    if (!panel) return;
    // ── NEVER REBUILD A PANEL SOMEBODY IS USING ────────────────────────────
    //
    // The graph republishes between structure polls - the ping loop rebuilds and
    // emits every few seconds - and a full render replaces this panel's markup.
    // With the cabling picker open that destroys the `<select>` mid-choice, so
    // the dropdown snapped shut every couple of seconds and the control was
    // unusable. Reported, and it is the same hazard any future input here would
    // have.
    //
    // Focus is the honest test for "in use": nothing else in the panel takes it,
    // and the next render after the operator tabs or clicks away catches up.
    //
    // BUT A CLOSE IS NOT A REBUILD. With nothing selected the panel shuts
    // whatever has focus: the close button itself holds focus when clicked, so
    // with the guard first it cleared the selection and left the panel open.
    if (!st.sel || !st.data) { panel.className = 'topo-panel'; return; }
    if (panel.contains(document.activeElement)) return;
    const n = st.data.nodes.find((m) => m.key === st.sel);
    if (!n) { panel.className = 'topo-panel'; return; }

    // The rate on the link INTO this device, so the panel shows the throughput
    // of the cable it hangs off rather than the router's total.
    let rate: Rate | null = null;
    (st.data.edges || []).forEach((e) => {
      if (e.to === n.key) {
        const r = deps.rateFor(e.iface);
        if (r) rate = r;
      }
    });

    const closeBtn = (): void => {
      const c = byId('topoPanelClose');
      if (c) c.addEventListener('click', () => deps.selectNode(null));
    };

    if (n.kind === 'client' && 'attrib' in n) {
      renderClientPanel(panel, n);
      panel.className = 'topo-panel open';
      closeBtn();
      return;
    }

    let badges = '<span class="pill pill-muted">' + esc(typeLabel(n.type)) + '</span>';
    // A GUESS IS LABELLED A GUESS. `caps` means the device advertised what it
    // is; anything else means the type came from its board name or platform.
    if (n.kind !== 'core' && n.typeSource !== 'caps') {
      badges += '<span class="pill pill-warn" title="' + esc(t('pages.networkTopology.guessedTip')) + '">' +
        esc(t('pages.networkTopology.guessed')) + '</span>';
    }
    if (n.gone) {
      badges += '<span class="pill pill-err">' + esc(t('pages.networkTopology.offline')) + '</span>';
    }
    (n.running || []).forEach((r) => { badges += '<span class="pill pill-muted">' + esc(r) + '</span>'; });

    let live = '';
    if (n.kind !== 'core') {
      live += row(t('pages.networkTopology.latency'), st.data.pingDenied ? t('pages.networkTopology.unavailableTest')
        : (n.rtt !== null && isFinite(n.rtt) ? n.rtt.toFixed(1) + ' ms' : '-'));
      live += row(t('pages.networkTopology.loss'), n.loss !== null && isFinite(n.loss) ? n.loss + '%' : '-');
    } else if ('cpuLoad' in n) {
      live += row('CPU', n.cpuLoad !== null && isFinite(n.cpuLoad) ? n.cpuLoad + '%' : '');
      live += row(t('pages.networkTopology.memory'), n.memPct !== null && isFinite(n.memPct) ? n.memPct + '%' : '');
    }
    if (rate) {
      live += row(t('pages.networkTopology.linkDown'), fmtMbps((rate as Rate).rx));
      live += row(t('pages.networkTopology.linkUp'), fmtMbps((rate as Rate).tx));
    }

    // What the device ENABLES, falling back to what it merely supports - the
    // same preference the collector applies when classifying it.
    const caps = (n.capsEnabled && n.capsEnabled.length ? n.capsEnabled : (n.caps || [])).join(', ');

    panel.innerHTML =
      '<div class="topo-panel-hdr" style="color:var(' + statusVar(n) + ')">' +
        '<svg viewBox="0 0 24 24">' + glyph(n.type) + '</svg>' +
        '<span class="topo-panel-name">' + esc(n.name || n.key) + '</span>' +
        '<button class="topo-panel-close" id="topoPanelClose" aria-label="' + esc(t('common.close')) + '">&times;</button>' +
      '</div>' +
      '<div class="topo-badges">' + badges + '</div>' +
      '<dl class="topo-kv">' +
        row('IPv4', n.ip) + row('IPv6', n.ip6) + row('MAC', n.mac) +
        row(t('pages.networkTopology.board'), n.board) + row(t('pages.networkTopology.platform'), n.platform) + row(t('pages.networkTopology.version'), n.version) +
        row(t('pages.networkTopology.softwareId'), n.softwareId) + row(t('common.uptime'), n.uptime) +
      '</dl>' +
      (live ? '<div class="topo-panel-sec">' + esc(t('pages.networkTopology.live')) + '</div><dl class="topo-kv">' + live + '</dl>' : '') +
      '<div class="topo-panel-sec">' + esc(t('pages.networkTopology.discovery')) + '</div>' +
      '<dl class="topo-kv">' +
        row(t('pages.networkTopology.behindRow'), parentName(n) +
          ('pinned' in n && n.pinned ? ' ' + t('pages.networkTopology.pinnedParen') : '')) +
        row(t('pages.networkTopology.routerPort'), n.port || (n.ifaces || []).join(', ')) +
        row(t('pages.networkTopology.remotePort'), n.remoteIface) +
        row(t('pages.networkTopology.seenVia'), (n.via || []).join(', ')) +
        row(t('pages.networkTopology.reportedBy'), st.fleetOwner[n.key]) +
        row(t('pages.networkTopology.age'), n.ageSec !== null && isFinite(n.ageSec) ? n.ageSec + ' s'
          : (n.gone ? t('pages.networkTopology.noLongerAdvertising') : '')) +
        row(t('pages.networkTopology.capabilities'), caps || (n.kind === 'core' ? '' : t('pages.networkTopology.noneAdvertised'))) +
        row(t('pages.networkTopology.description'), n.description) +
      '</dl>' +
      // The core has nothing to hang off, so it gets no picker.
      (n.kind === 'neighbor' ? pinPicker(n.key) : '');

    // ── A SwOS SWITCH (#142) ────────────────────────────────────────────
    //
    // A neighbour that IS a stored switch opens it on the Devices page; one
    // that looks like SwOS and is not stored can be added, its address filled
    // in. See swos-switches.ts for why the look is a heuristic.
    if (n.kind === 'neighbor') {
      const known = switchForNeighbor(n.mac, n.ip);
      const btn = known
        ? '<button class="sbtn sbtn-ghost is-sm" type="button" id="topoSwOpen">' + esc(t('pages.networkTopology.openInDevices')) + '</button>'
        : looksLikeSwOS(n.platform, n.version)
          ? '<button class="sbtn sbtn-ghost is-sm" type="button" id="topoSwAdd">' + esc(t('pages.networkTopology.addToMikrodash')) + '</button>'
          : '';
      if (btn) {
        panel.insertAdjacentHTML('beforeend', '<div class="topo-panel-sec">' + esc(t('pages.networkTopology.swosSwitch')) + '</div><div class="topo-sw-act">' + btn + '</div>');
        byId('topoSwOpen')?.addEventListener('click', () => {
          (document.querySelector('.nav-item[data-page="devices"]') as HTMLElement | null)?.click();
          if (known) openDeviceModal(known.id);
        });
        byId('topoSwAdd')?.addEventListener('click', () =>
          openSwitchForm(null, { host: n.ip || '', label: n.identity || '' }));
      }
    }

    panel.className = 'topo-panel open';
    closeBtn();
    if (n.kind === 'neighbor') { wirePinPicker(n.key); wirePinPortBtn(n.key); }
  }

  return { renderPanel };
}
