import type { Evento, SiteConfig } from '../types';
import { THEME_FESTIVAL } from '../theme/palette';

// ---------------------------------------------------------------------------
// DADOS DO TENANT — STILASP
// Conteúdo editorial do portal (títulos, textos, resumo, passos). O que vem do
// backend é apenas o `status_portal` (services/statusPortal.ts).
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
      'Sorteio das colônias de Bertioga, Caraguatatuba e Mongaguá para o Carnaval. Uma inscrição por CPF.',
    status: 'aberto',
    cor: 'magenta',
    // O card mostra apenas o valor de cada meta, com um ícone ao lado. Duas
    // datas seguidas sem rótulo não dizem qual é qual, então o rótulo entra
    // no próprio texto.
    metas: [
      { k: 'Inscrições', v: 'Inscrições: 14/12 a 21/01' },
      { k: 'Pacote', v: 'Período de uso: 05 a 10/02/2027' },
      { k: 'Colônias', v: 'Bertioga, Caraguatatuba e Mongaguá' },
    ],
    goLabel: 'Inscrever-se',
    detalhe: {
      lead:
        'As colônias de férias do sindicato no Carnaval, sorteadas entre os associados: Bertioga, Caraguatatuba e Mongaguá.',
      sobre: [
        'As inscrições ficam abertas de 14 de dezembro de 2026 a 21 de janeiro de 2027. Cada CPF pode se inscrever uma única vez.',
        'A inscrição é online e leva poucos minutos: basta o CPF, seus dados e o aceite do regulamento. Ao concluir, o comprovante com o número do protocolo aparece na tela — guarde-o, é ele que identifica sua participação no sorteio.',
        'O pagamento da reserva deverá ser efetuado até 28 de janeiro de 2027, por pix, depósito bancário, cartão de crédito ou débito, ou dinheiro na sede e subsedes. Os suplentes pagam entre 29 de janeiro e 2 de fevereiro de 2027.',
        'O pacote de Carnaval vai das 8h do dia 5 de fevereiro de 2027 às 18h do dia 10 de fevereiro de 2027.',
      ],
      resumo: [
        { k: 'Inscrições', v: '14/12/2026 a 21/01/2027' },
        { k: 'Participação', v: 'Uma inscrição por CPF' },
        { k: 'Pagamento da reserva', v: 'Até 28/01/2027' },
        { k: 'Suplentes', v: '29/01 a 02/02/2027' },
        { k: 'Pacote', v: '05/02 às 8h até 10/02 às 18h' },
        { k: 'Colônias', v: 'Bertioga, Caraguatatuba e Mongaguá' },
        { k: 'Formas de pagamento', v: 'Pix, depósito, cartão ou dinheiro' },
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
  subtitulo: 'Laticínios e Alimentação de São Paulo',
  marca: 'S',
  ano: '2026',
  theme: THEME_FESTIVAL,
  hero: {
    kicker: 'Eventos do sindicato · 2026',
    titulo: 'A agenda que move a categoria.',
    subtitulo:
      'Sorteios e ações do sindicato para os trabalhadores da categoria. Inscrição online, na hora, sem filas.',
  },
  sobre: {
    titulo: 'Benefícios que chegam a quem é da base.',
    texto:
      'O sindicato mantém colônias de férias e promove ações ao longo do ano para os trabalhadores de laticínios e alimentação de São Paulo. Todas as inscrições, num só lugar.',
  },
  contato: {
    endereco: 'Avenida Celso Garcia, 1588 — Brás, São Paulo/SP',
    whatsapp: '(11) 3019-3966',
  },
  stats: [
    { n: '3', l: 'colônias de férias' },
    { n: '6', l: 'dias de pacote' },
    { n: '1', l: 'inscrição por CPF' },
    { n: '100%', l: 'inscrição online' },
  ],
};
