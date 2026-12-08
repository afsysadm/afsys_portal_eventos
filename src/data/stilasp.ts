import type { Evento, SiteConfig } from '../types';
import { THEME_FESTIVAL } from '../theme/palette';

// ---------------------------------------------------------------------------
// DADOS DO TENANT — STILASP
// Conteúdo editorial do portal (títulos, textos, resumo, passos). O que vem do
// backend é apenas o `status_portal` (services/statusPortal.ts).
// Campos marcados com ph:true são placeholders a confirmar com o cliente.
// ---------------------------------------------------------------------------

export const EVENTOS: Evento[] = [
  {
    // id e slug espelham a inscrição criada no Perfex (tenant stilasp).
    id: 1,
    slug: 'sorteio-colonias-de-ferias-carnaval',
    titulo: 'Sorteio Colônias de Férias Carnaval',
    tituloPoster: 'Colônias\nde Férias\nCarnaval',
    kicker: 'Benefício do associado',
    descricao:
      'Sorteio das colônias de férias de Carnaval. Participação exclusiva para sócios e aposentados da base.',
    status: 'aberto',
    cor: 'magenta',
    metas: [
      { k: 'Inscrições', v: '08/12 — 13/01' },
      { k: 'Sorteio', v: 'A definir', ph: true },
      { k: 'Participação', v: 'Sócios e aposentados' },
    ],
    goLabel: 'Inscrever-se',
    detalhe: {
      lead:
        'As colônias de férias de Carnaval, sorteadas entre os sócios e aposentados da base.',
      sobre: [
        'A inscrição é online e leva poucos minutos: basta o CPF, seus dados e o aceite do regulamento. Ao concluir, o comprovante com o número do protocolo aparece na tela — guarde-o, é ele que identifica sua participação no sorteio.',
        'A participação é exclusiva de quem é sindicalizado na base do sindicato ou consta na relação de aposentados. O sistema confere isso no momento em que você digita o CPF.',
      ],
      resumo: [
        { k: 'Inscrições', v: '08/12 — 13/01' },
        { k: 'Sorteio', v: 'A definir', ph: true },
        { k: 'Participação', v: 'Sócios e aposentados' },
        { k: 'Valor', v: 'Gratuito' },
      ],
      passos: [
        { titulo: 'Seu CPF', desc: 'Conferimos seu cadastro na base.' },
        { titulo: 'Seus dados', desc: 'Nome, contato e cidade.' },
        { titulo: 'Revisão', desc: 'Você confere tudo antes de enviar.' },
        { titulo: 'Comprovante', desc: 'O protocolo aparece na tela.' },
      ],
    },
  },
];

export const SITE_CONFIG: SiteConfig = {
  tenant: 'stilasp',
  nome: 'STILASP',
  subtitulo: 'Trabalhadores na Indústria da Alimentação',
  marca: 'S',
  ano: '2026',
  theme: THEME_FESTIVAL,
  hero: {
    kicker: 'Eventos do sindicato · 2026',
    titulo: 'A agenda que move a categoria.',
    subtitulo:
      'Sorteios e ações do sindicato para a categoria. Inscrição online, na hora, sem filas.',
  },
  sobre: {
    titulo: 'Benefícios que chegam a quem é da base.',
    texto:
      'O sindicato promove sorteios e ações ao longo do ano para os trabalhadores da categoria e seus aposentados. Todas as inscrições, num só lugar.',
  },
  contato: {
    endereco: 'Endereço do sindicato',
    whatsapp: 'Contato / WhatsApp',
  },
  stats: [
    { n: '1', l: 'evento em 2026' },
    { n: '1', l: 'com inscrição aberta' },
    { n: '370', l: 'aposentados na base' },
    { n: '100%', l: 'inscrição online' },
  ],
};
