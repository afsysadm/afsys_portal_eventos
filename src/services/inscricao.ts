import type { Evento } from '../types';
import type {
  InscricaoForm,
  CpfCheckResult,
  SubmitResult,
  StatusInscricao,
  EnviarOtpResult,
  ValidarOtpResult,
  ContatoPreferido,
  CriancaForm,
  SolicitarConsultaResult,
  VerInscricaoResult,
  InscricaoConsulta,
} from '../types/inscricao';
import { MAX_CRIANCAS, CANAIS_OTP_PADRAO } from '../types/inscricao';
import { onlyDigits } from '../lib/validators';
import { apiBase } from '../config';

// ---------------------------------------------------------------------------
// SERVIÇO DE INSCRIÇÃO
//
// Fala com o endpoint público do módulo afsys_inscricoes (rotas sob publico/,
// isentas de CSRF, protegidas por Turnstile). O servidor faz a checagem de CPF,
// o enriquecimento na base AFSYS, valida MIME/tamanho do arquivo, recalcula o
// status e gera o protocolo — por isso confiamos na resposta do servidor.
//
// Erros são lançados com a mensagem = código do backend (ex.: 'turnstile_falhou',
// 'inscricoes_encerradas'), para que a página exiba a mensagem apropriada.
// ---------------------------------------------------------------------------

// Regra de status local (só para exibição otimista; o servidor é a fonte da
// verdade e devolve o status final).
//  - sem CNPJ                  => PENDENCIA CNPJ
//  - com CNPJ e sem holerite   => PENDENTE HOLERITE
//  - com CNPJ e com holerite   => INSCRITO
export function calcularStatus(form: InscricaoForm): StatusInscricao {
  if (form.temCnpj === 'Não') return 'PENDENCIA CNPJ';
  if (form.possuiHolerite === 'Não') return 'PENDENTE HOLERITE';
  return 'INSCRITO';
}

// Checagem de CPF — etapa [1].
// POST publico/checar_cpf/{slug} com { CPF (maiúsculo), turnstile_token }.
// O servidor limpa a máscara internamente; enviamos só os dígitos.
export async function checarCpf(
  cpf: string,
  slug: string,
  turnstileToken: string
): Promise<CpfCheckResult> {
  const url = `${apiBase()}/afsys_inscricoes/publico/checar_cpf/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ CPF: onlyDigits(cpf), turnstile_token: turnstileToken }),
  });

  let data: {
    ok?: boolean;
    ja_inscrito?: boolean;
    pendencia?: 'cnpj' | 'holerite' | null;
    passo?: number;
    id?: number;
    protocolo?: string;
    data_inscricao?: string | null;
    nome_afsys?: string | null;
    whatsapp_masc?: string | null;
    email_masc?: string | null;
    sindicalizado?: boolean | null;
    cnpj_afsys?: string | null;
    empresa_afsys?: string | null;
    isento_holerite?: boolean | null;
    canais_otp?: unknown;
    otp_obrigatorio?: boolean | null;
    campos?: { ativos?: unknown; obrigatorios?: unknown } | null;
    elegivel?: boolean | null;
    mensagem?: string | null;
    motivo?: string | null;
    data_hora_inscricao?: string | null;
    error?: string;
  } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok) {
    // cpf_invalido, turnstile_falhou, evento_nao_encontrado, method_not_allowed…
    throw new Error(data.error || 'checar_falhou');
  }

  // Nome na base do sindicato: null quando o CPF não é da base (ou a consulta
  // falhou). Normalizamos para string vazia = "não encontrado".
  const texto = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const nomeAfsys = texto(data.nome_afsys);
  // Contatos mascarados: mesma normalização (null/ausente/vazio => '').
  const whatsappMasc = texto(data.whatsapp_masc);
  const emailMasc = texto(data.email_masc);

  // Vínculo com o sindicato. Só o true explícito pula etapas — campo ausente,
  // null ou qualquer outro valor mantém o fluxo completo.
  const sindicalizado = data.sindicalizado === true;
  const cnpjAfsys = texto(data.cnpj_afsys);
  const empresaAfsys = texto(data.empresa_afsys);

  // Isenção de holerite (empresa na lista do sindicato). Só o true explícito
  // pula a etapa; campo ausente — backend antigo — mantém o fluxo atual.
  const isentoHolerite = data.isento_holerite === true;

  // Canais de OTP habilitados no evento.
  const canaisOtp = lerCanaisOtp(data.canais_otp);

  // O evento exige código? Só o false explícito desliga a etapa; ausente —
  // backend antigo — mantém a verificação como sempre.
  const otpObrigatorio = data.otp_obrigatorio !== false;

  // Campos habilitados no evento. Lista ausente => backend anterior à v1.7.0:
  // o wizard segue pedindo tudo, como antes.
  const camposAtivos = Array.isArray(data.campos?.ativos)
    ? (data.campos!.ativos as unknown[]).filter((c): c is string => typeof c === 'string')
    : undefined;

  // Elegibilidade: `elegivel === false` encerra aqui. O backend não devolve
  // nome, contato nem nada do fluxo nesse caso — só a mensagem do sindicato.
  if (data.elegivel === false) {
    return {
      found: false,
      elegivel: false,
      mensagemNaoElegivel: texto(data.mensagem),
    };
  }

  // Inscrição completa (INSCRITO) → bloqueia com a tela "já inscrito".
  if (data.ja_inscrito) {
    return {
      found: true,
      protocolo: data.protocolo,
      dataInscricao: data.data_inscricao ?? null,
      dataHoraInscricao: data.data_hora_inscricao ?? null,
    };
  }

  // Inscrição existente porém pendente (cnpj/holerite) → retoma o wizard no
  // passo que falta. A navegação é decidida por `pendencia` (semântica), não
  // pelo índice `passo` do backend (que é 1-indexado).
  if (data.pendencia === 'cnpj' || data.pendencia === 'holerite') {
    return {
      found: false,
      pendencia: data.pendencia,
      passo: data.passo,
      id: data.id,
      protocolo: data.protocolo,
      dataInscricao: data.data_inscricao ?? null,
      dataHoraInscricao: data.data_hora_inscricao ?? null,
      // Completar a pendência também passa pela etapa de verificação: os canais
      // habilitados e a exigência do código precisam vir junto.
      canaisOtp,
      otpObrigatorio,
      camposAtivos,
    };
  }

  return {
    found: false,
    nomeAfsys,
    whatsappMasc,
    emailMasc,
    sindicalizado,
    cnpjAfsys,
    empresaAfsys,
    isentoHolerite,
    canaisOtp,
    otpObrigatorio,
    camposAtivos,
    elegivel: true,
  };
}

// Lê `canais_otp` da checagem: descarta o que não for canal conhecido e cai no
// padrão (os dois) quando a lista vem ausente, vazia ou toda inválida — assim
// um backend sem o campo continua se comportando como antes.
function lerCanaisOtp(bruto: unknown): ContatoPreferido[] {
  if (!Array.isArray(bruto)) return CANAIS_OTP_PADRAO;
  const canais = CANAIS_OTP_PADRAO.filter((c) => bruto.includes(c));
  return canais.length > 0 ? canais : CANAIS_OTP_PADRAO;
}

// ---------------------------------------------------------------------------
// VERIFICAÇÃO POR CÓDIGO (OTP) — etapa final, depois da Revisão
//
// São duas chamadas independentes, cada uma com o SEU token do Turnstile (que é
// de uso único): publico/enviar_otp e publico/validar_otp. Quem chama precisa
// renovar o desafio entre elas — ver InscricaoPage.
// ---------------------------------------------------------------------------

// Dispara o envio do código no canal escolhido. `destino` vai como o usuário
// confirmou na tela (celular só com dígitos; e-mail sem espaços).
export async function enviarOtp(
  cpf: string,
  slug: string,
  canal: ContatoPreferido,
  destino: string,
  turnstileToken: string
): Promise<EnviarOtpResult> {
  const url = `${apiBase()}/afsys_inscricoes/publico/enviar_otp/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      CPF: onlyDigits(cpf),
      canal,
      destino,
      turnstile_token: turnstileToken,
    }),
  });

  let data: { ok?: boolean; validade_min?: number; error?: string; motivo?: string } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok) {
    // canal_desabilitado (canal desligado no evento), canal_invalido,
    // envio_falhou, turnstile_falhou, cpf_invalido…
    throw new Error(data.error || 'envio_falhou');
  }

  return { validadeMin: Number(data.validade_min) || 0 };
}

// Confere o código digitado. Devolve resultado (não lança) nos erros de
// negócio, porque `codigo_invalido` traz `restantes` — que a tela mostra.
export async function validarOtp(
  cpf: string,
  slug: string,
  codigo: string,
  turnstileToken: string
): Promise<ValidarOtpResult> {
  const url = `${apiBase()}/afsys_inscricoes/publico/validar_otp/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      CPF: onlyDigits(cpf),
      codigo: onlyDigits(codigo),
      turnstile_token: turnstileToken,
    }),
  });

  let data: { ok?: boolean; restantes?: number; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (data.ok) return { ok: true };

  return {
    ok: false,
    erro: data.error || 'codigo_invalido',
    restantes: typeof data.restantes === 'number' ? data.restantes : undefined,
  };
}

// ---------------------------------------------------------------------------
// CONSULTA E EDIÇÃO DA INSCRIÇÃO EXISTENTE
//
// Caminho de quem JÁ está inscrito e quer rever/alterar os próprios dados.
// A prova de identidade é o contato usado NA INSCRIÇÃO (não o do cadastro do
// sindicato): o servidor confere e só então manda o código. Nenhum dado da
// inscrição sai antes do código validado — por isso ver_inscricao também exige
// o OTP e devolve `otp_nao_validado` sem ele.
//
// Como no wizard, cada chamada consome um token do Turnstile: quem chama
// renova o desafio entre elas.
// ---------------------------------------------------------------------------

// Converte a lista de crianças da API (snake_case) para o formato do formulário.
function lerCriancas(bruto: unknown): CriancaForm[] {
  if (!Array.isArray(bruto)) return [];
  return bruto.map((c) => {
    const item = (c ?? {}) as Record<string, unknown>;
    return {
      nome: typeof item.nome === 'string' ? item.nome : '',
      // Os textos vêm da lista fechada do backend; o cast só reconcilia o tipo.
      vinculo: (item.vinculo ?? '') as CriancaForm['vinculo'],
      faixaEtaria: (item.faixa_etaria ?? '') as CriancaForm['faixaEtaria'],
    };
  });
}

// Pede o código para consultar. `contato` é o WhatsApp OU o e-mail informado na
// inscrição — mandamos como digitado (só sem espaços nas pontas): quem decide
// qual é, e se confere, é o servidor.
export async function solicitarConsulta(
  cpf: string,
  slug: string,
  contato: string,
  turnstileToken: string
): Promise<SolicitarConsultaResult> {
  const url = `${apiBase()}/afsys_inscricoes/publico/solicitar_consulta/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      CPF: onlyDigits(cpf),
      contato: contato.trim(),
      turnstile_token: turnstileToken,
    }),
  });

  let data: { ok?: boolean; canal?: string; validade_min?: number; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok) {
    // contato_nao_confere, procure_sindicato, inscricao_nao_encontrada,
    // envio_falhou, turnstile_falhou…
    throw new Error(data.error || 'consulta_falhou');
  }

  const canal = data.canal === 'whatsapp' || data.canal === 'email' ? data.canal : '';
  return { canal, validadeMin: Number(data.validade_min) || 0 };
}

// Traz os dados da inscrição. Só responde depois do código validado.
export async function verInscricao(
  cpf: string,
  slug: string,
  turnstileToken: string
): Promise<VerInscricaoResult> {
  const url = `${apiBase()}/afsys_inscricoes/publico/ver_inscricao/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ CPF: onlyDigits(cpf), turnstile_token: turnstileToken }),
  });

  let data: {
    ok?: boolean;
    editavel?: boolean;
    inscricao?: Record<string, unknown>;
    error?: string;
  } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok || !data.inscricao) {
    throw new Error(data.error || 'consulta_falhou');
  }

  const i = data.inscricao;
  const txt = (v: unknown): string => (typeof v === 'string' ? v : '');

  const inscricao: InscricaoConsulta = {
    protocolo: txt(i.protocolo),
    status: txt(i.status),
    nomeCompleto: txt(i.nome_completo),
    cpf: txt(i.cpf), // já vem mascarado do servidor
    whatsapp: txt(i.whatsapp),
    email: txt(i.email),
    cidade: txt(i.cidade),
    empresa: txt(i.empresa),
    dataInscricao: txt(i.data_inscricao),
    criancas: lerCriancas(i.criancas),
  };

  return { editavel: data.editavel === true, inscricao };
}

// Salva a lista de crianças. É o único campo editável pela consulta.
export async function editarInscricao(
  cpf: string,
  slug: string,
  criancas: CriancaForm[],
  turnstileToken: string
): Promise<CriancaForm[]> {
  const url = `${apiBase()}/afsys_inscricoes/publico/editar_inscricao/${slug}`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      CPF: onlyDigits(cpf),
      // String JSON, no mesmo formato do submit.
      CRIANCAS: JSON.stringify(normalizarCriancas(criancas)),
      turnstile_token: turnstileToken,
    }),
  });

  let data: { ok?: boolean; criancas?: unknown; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok) {
    // fora_do_periodo, criancas_invalidas, otp_nao_validado…
    throw new Error(data.error || 'edicao_falhou');
  }

  // O servidor devolve a lista já normalizada: é ela que passa a valer na tela.
  return lerCriancas(data.criancas);
}

// Monta o corpo (multipart) no formato esperado pelo módulo afsys_inscricoes.
// Os campos *_AFSYS e os de data/registro são anexados pelo servidor; aqui vão
// só os coletados. Os nomes NÃO podem ser renomeados (o backend lê $_POST com
// exatamente estes nomes).
function montarCampos(form: InscricaoForm): Record<string, string> {
  return {
    CPF: onlyDigits(form.cpf),
    NOME_COMPLETO: form.nomeCompleto.trim(),
    LGPD: form.lgpd ? 'Autorizo' : 'Não Autorizo',
    QUER_SE_SINDICALIZAR: form.querSindicalizar || '',
    TRABALHADOR_TEM_CNPJ: form.temCnpj || '',
    CNPJ_TRABALHADOR: form.temCnpj === 'Sim' ? onlyDigits(form.cnpj) : '',
    EMPRESA_NOME: form.temCnpj === 'Sim' ? form.empresaNome.trim() : '',
    TRABALHADOR_CIDADE: form.cidade.trim(),
    WHATSAPP: onlyDigits(form.whatsapp),
    EMAIL: form.email.trim(),
    CONTATO_PREFERIDO: form.contatoPreferido,
    POSSUI_HOLERITE: form.possuiHolerite || '',
    ENVIO_HOLERITE: form.holeriteNome || '',
    // Escolha única do evento. Vazio nos eventos que não têm a pergunta — o
    // backend ignora o campo nesse caso.
    OPCAO_ESCOLHIDA: form.opcaoEscolhida || '',
    STATUS: calcularStatus(form),
    PROTOCOLO: '', // gerado no servidor; enviamos vazio
  };
}

// Payload reduzido para COMPLETAR uma inscrição pendente: envia só o CPF (chave
// de localização) + os campos do passo que faltava. O backend preserva o resto
// da inscrição original (nome, whatsapp, cidade, consentimento LGPD etc. ficam
// blindados no update) e recalcula status/protocolo.
function montarCamposPendencia(
  form: InscricaoForm,
  tipo: 'cnpj' | 'holerite'
): Record<string, string> {
  const base: Record<string, string> = { CPF: onlyDigits(form.cpf) };
  if (tipo === 'cnpj') {
    base.TRABALHADOR_TEM_CNPJ = form.temCnpj || '';
    base.CNPJ_TRABALHADOR = form.temCnpj === 'Sim' ? onlyDigits(form.cnpj) : '';
    base.EMPRESA_NOME = form.temCnpj === 'Sim' ? form.empresaNome.trim() : '';
    // Fluxo cnpj é ENCADEADO (CNPJ → Holerite): o holerite também é coletado
    // agora, então vai no payload. O backend só marca INSCRITO com os DOIS
    // (possui_cnpj=1 E possui_holerite=1); sem estes campos ficaria PENDENTE HOLERITE.
    base.POSSUI_HOLERITE = form.possuiHolerite || '';
    base.ENVIO_HOLERITE = form.holeriteNome || '';
  } else {
    base.POSSUI_HOLERITE = form.possuiHolerite || '';
    base.ENVIO_HOLERITE = form.holeriteNome || '';
  }
  return base;
}

// Crianças prontas para o payload: só as completas, com os rótulos exatos que a
// validação server-side espera, e no máximo MAX_CRIANCAS (o backend recusa mais
// que isso com `criancas_invalidas`). Vale para o submit e para a edição.
function normalizarCriancas(
  criancas: CriancaForm[]
): { nome: string; vinculo: string; faixa_etaria: string }[] {
  return criancas
    .filter((c) => c.nome.trim() !== '' && c.vinculo !== '' && c.faixaEtaria !== '')
    .slice(0, MAX_CRIANCAS)
    .map((c) => ({
      nome: c.nome.trim(),
      vinculo: c.vinculo,
      faixa_etaria: c.faixaEtaria,
    }));
}

function montarCriancas(form: InscricaoForm) {
  return normalizarCriancas(form.criancas);
}

// Submit final — multipart/form-data. O arquivo do holerite vai no campo `file`
// e só é anexado quando "Possui holerite? = Sim" E o usuário anexou algo válido.
// Não definimos Content-Type manualmente: o browser inclui o boundary correto.
// Quando `completando` é informado, envia o payload mínimo (só o que falta).
export async function submitInscricao(
  form: InscricaoForm,
  evento: Evento,
  turnstileToken: string,
  completando?: 'cnpj' | 'holerite' | null
): Promise<SubmitResult> {
  const fd = new FormData();
  const campos = completando ? montarCamposPendencia(form, completando) : montarCampos(form);
  for (const [k, v] of Object.entries(campos)) fd.append(k, v);

  fd.append('turnstile_token', turnstileToken);
  fd.append('website', ''); // honeypot — deve permanecer SEMPRE vazio

  // CRIANCAS só existe nos eventos que pedem crianças. Vai como JSON em um
  // campo do multipart (o corpo é multipart por causa do arquivo do holerite,
  // então o array não caberia em campos soltos). Omitida a chave, o backend
  // ignora — é assim que os demais eventos seguem com o payload de sempre.
  // Em modo "completar pendência" nada disso é reenviado: o backend preserva
  // os dados da inscrição original.
  if (!completando && evento.pedeCriancas) {
    const criancas = montarCriancas(form);
    if (criancas.length > 0) fd.append('CRIANCAS', JSON.stringify(criancas));
  }

  if (form.possuiHolerite === 'Sim' && form.holeriteArquivo) {
    fd.append('file', form.holeriteArquivo, form.holeriteArquivo.name);
  }

  const url = `${apiBase()}/afsys_inscricoes/publico/submit/${evento.slug}`;

  const res = await fetch(url, { method: 'POST', body: fd });

  let data: {
    ok?: boolean;
    protocolo?: string;
    status?: string;
    ja_inscrito?: boolean;
    error?: string;
  } = {};
  try {
    data = await res.json();
  } catch {
    throw new Error('resposta_invalida');
  }

  if (!data.ok) {
    // validacao, turnstile_falhou, inscricoes_encerradas,
    // evento_nao_encontrado, insert_failed…
    throw new Error(data.error || 'submit_falhou');
  }

  // Protocolo vem pronto do servidor (pode ser 'GC-…', 'INSC-…' ou até 'OK' no
  // caso do honeypot). O front apenas exibe — não formata nem presume o padrão.
  return {
    protocolo: data.protocolo || '',
    status: (data.status as StatusInscricao) || 'INSCRITO',
    jaInscrito: !!data.ja_inscrito,
  };
}
