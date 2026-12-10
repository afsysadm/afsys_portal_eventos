import { apiBase } from '../config';

// ---------------------------------------------------------------------------
// SERVIÇO — STATUS DO PORTAL (janela de inscrições)
//
// Único dado que vem do backend nesta fase: o `status_portal` de cada evento.
// Todo o conteúdo (títulos, textos, resumo, passos) continua em src/data/, por
// tenant. A base da API também é do tenant resolvido (config.ts → apiBase()).
//
// GET publico/eventos →
//   { ok: true, eventos: [{ slug, status_portal: 'aberto' | 'encerrado' | 'em_breve', … }] }
//
// A resposta é buscada UMA vez por sessão de página e reaproveitada (a home
// renderiza vários cards; não faz sentido um fetch por card).
//
// Falha de rede/API fora do ar NÃO pode travar o portal: nesse caso o mapa vem
// vazio e o front trata como aberto — o backend segue sendo a autoridade e
// recusa o submit com `inscricoes_encerradas` se estiver fora do prazo.
// ---------------------------------------------------------------------------

export type StatusPortal = 'aberto' | 'em_breve' | 'encerrado';

// slug -> status_portal (só os eventos que o backend conhece)
export type StatusPortalMap = Record<string, string>;

// Tempo máximo de espera pela API: passado isso, o portal segue liberado.
const TIMEOUT_MS = 6000;

let cache: Promise<PortalData> | null = null;

interface EventoApi {
  slug?: string;
  status_portal?: string;
  campos?: { ativos?: unknown } | null;
  otp_obrigatorio?: boolean | null;
  opcao?: { label?: unknown; itens?: unknown; obrigatorio?: unknown } | null;
}

// Pergunta de escolha única do evento (colônia, turno, unidade...). O backend
// manda `opcao: null` quando o evento não tem opções cadastradas.
export interface OpcaoEvento {
  label: string;
  itens: string[];
  obrigatorio: boolean;
}

// slug -> escolha única do evento, quando houver.
export type OpcaoPortalMap = Record<string, OpcaoEvento>;

// slug -> campos habilitados no evento (aba Campos). Usado para montar a régua
// de etapas já na abertura da página, antes de a pessoa digitar o CPF.
export type CamposPortalMap = Record<string, string[]>;

// slug -> o evento exige código de verificação? Ausente = exige (backend
// anterior à v1.7.1), que é o comportamento histórico.
export type OtpPortalMap = Record<string, boolean>;

interface PortalData {
  status: StatusPortalMap;
  campos: CamposPortalMap;
  otp: OtpPortalMap;
  opcao: OpcaoPortalMap;
}

async function buscar(): Promise<PortalData> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${apiBase()}/afsys_inscricoes/publico/eventos`, {
      signal: ctrl.signal,
    });
    const data: { ok?: boolean; eventos?: EventoApi[] } = await res.json();
    if (!data.ok || !Array.isArray(data.eventos)) {
      return { status: {}, campos: {}, otp: {}, opcao: {} };
    }

    const status: StatusPortalMap = {};
    const campos: CamposPortalMap = {};
    const otp: OtpPortalMap = {};
    const opcao: OpcaoPortalMap = {};
    for (const ev of data.eventos) {
      if (ev && typeof ev.slug === 'string' && ev.slug) {
        status[ev.slug] = String(ev.status_portal ?? '');
        if (Array.isArray(ev.campos?.ativos)) {
          campos[ev.slug] = (ev.campos!.ativos as unknown[]).filter(
            (c): c is string => typeof c === 'string'
          );
        }
        if (typeof ev.otp_obrigatorio === 'boolean') {
          otp[ev.slug] = ev.otp_obrigatorio;
        }
        // Só vira pergunta quando vêm opções de verdade; qualquer coisa fora
        // do formato esperado é ignorada e o evento segue sem a etapa.
        const op = ev.opcao;
        if (op && Array.isArray(op.itens)) {
          const itens = (op.itens as unknown[]).filter(
            (i): i is string => typeof i === 'string' && i.trim() !== ''
          );
          if (itens.length > 0) {
            opcao[ev.slug] = {
              label: typeof op.label === 'string' && op.label ? op.label : 'Escolha',
              itens,
              obrigatorio: op.obrigatorio !== false,
            };
          }
        }
      }
    }
    return { status, campos, otp, opcao };
  } catch {
    // Sem rede, CORS, JSON inválido, timeout… → portal segue liberado.
    return { status: {}, campos: {}, otp: {}, opcao: {} };
  } finally {
    clearTimeout(timer);
  }
}

// Mapa slug -> status_portal. Uma única chamada, reaproveitada por todos os
// componentes (a promise é memorizada, inclusive enquanto está em voo).
export function getStatusPortal(): Promise<StatusPortalMap> {
  if (!cache) cache = buscar();
  return cache.then((d) => d.status);
}

// Campos habilitados de um evento. `null` quando o backend não informa
// (anterior à v1.7.0) ou quando a API não respondeu: o wizard pede tudo.
export async function camposDoEvento(slug: string): Promise<string[] | null> {
  if (!cache) cache = buscar();
  const d = await cache;
  return d.campos[slug] ?? null;
}

// O evento exige código de verificação? `null` quando o backend não informa:
// o wizard mantém a etapa, como sempre foi.
export async function otpDoEvento(slug: string): Promise<boolean | null> {
  if (!cache) cache = buscar();
  const d = await cache;
  return slug in d.otp ? d.otp[slug] : null;
}

// Escolha única do evento. `null` quando o evento não tem a pergunta (ou
// quando a API não respondeu): o wizard simplesmente não mostra a etapa.
export async function opcaoDoEvento(slug: string): Promise<OpcaoEvento | null> {
  if (!cache) cache = buscar();
  const d = await cache;
  return d.opcao[slug] ?? null;
}

// Regra única de leitura do status: só `aberto` permite inscrição.
// Slug desconhecido pelo backend (ou API indisponível) => não bloqueia.
export function permiteInscricao(mapa: StatusPortalMap, slug: string): boolean {
  const status = mapa[slug];
  return status === undefined ? true : status === 'aberto';
}

// Atalho para quem precisa do status de um único evento.
export async function inscricoesAbertas(slug: string): Promise<boolean> {
  return permiteInscricao(await getStatusPortal(), slug);
}
