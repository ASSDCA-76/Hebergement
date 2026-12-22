// Réseau local du CARE (sans internet) : le poste de commandement se signale aux autres postes.
// - réponse aux recherches « ASSDCA-HU? » envoyées en diffusion UDP par les postes ;
// - annonce périodique en diffusion (les postes peuvent aussi l'écouter).
'use strict';
const dgram = require('node:dgram');
const os = require('node:os');

const PORT_DECOUVERTE = 41234;
const QUESTION = 'ASSDCA-HU?';

function adressesLocales() {
  const r = [];
  for (const l of Object.values(os.networkInterfaces())) for (const i of l || []) {
    if (i.family === 'IPv4' && !i.internal) r.push(i);
  }
  return r;
}
function diffusion(i) { // adresse de diffusion du sous-réseau
  const a = i.address.split('.').map(Number), m = i.netmask.split('.').map(Number);
  return a.map((x, k) => (x & m[k]) | (~m[k] & 255)).join('.');
}

function demarrerAnnonce({ port, role = 'principal', nom = 'Poste de commandement', journal = () => {} }) {
  const message = () => Buffer.from(JSON.stringify({ app: 'assdca-hu', role, nom, port }));
  const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  s.on('error', (e) => journal(`Découverte locale indisponible (${e.code}).`));
  s.on('message', (m, rinfo) => {
    if (m.toString().startsWith(QUESTION)) s.send(message(), rinfo.port, rinfo.address);
  });
  s.bind(PORT_DECOUVERTE, () => {
    try { s.setBroadcast(true); } catch { /* sans diffusion : la réponse aux questions suffit */ }
  });
  const t = setInterval(() => {
    for (const i of adressesLocales()) s.send(message(), PORT_DECOUVERTE, diffusion(i), () => {});
  }, 3000);
  t.unref();
  return { arreter: () => { clearInterval(t); try { s.close(); } catch { /* déjà fermé */ } } };
}

module.exports = { PORT_DECOUVERTE, QUESTION, adressesLocales, diffusion, demarrerAnnonce };
