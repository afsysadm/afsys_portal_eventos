import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { Evento } from '../types';
import type {
  InscricaoForm,
  SubmitResult,
  CpfCheckResult,
  CriancaForm,
  ContatoPreferido,
  ChaveEtapa,
} from '../types/inscricao';
import {
  novoForm,
  novaCrianca,
  MAX_CRIANCAS,
  OTP_TAMANHO,
  CANAIS_OTP_PADRAO,
  validarCriancas,
} from '../types/inscricao';
import { getEvento } from '../services/events';
import {
  inscricoesAbertas,
  camposDoEvento,
  otpDoEvento,
  opcaoDoEvento,
} from '../services/statusPortal';
import type { OpcaoEvento } from '../services/statusPortal';
import { checarCpf, submitInscricao, enviarOtp, validarOtp } from '../services/inscricao';
import {
  onlyDigits,
  maskCPF,
  maskCNPJ,
  maskPhone,
  isValidCPF,
  isValidCNPJ,
  isValidPhone,
  isValidEmail,
  validarHolerite,
} from '../lib/validators';
import { lerRascunho, salvarRascunho, limparRascunho } from '../lib/rascunhoInscricao';
import { Nav } from '../components/Nav';
import { Stepper } from '../components/inscricao/Stepper';
import { CriancasEditor } from '../components/inscricao/CriancasEditor';
import { ConsultaInscricao } from '../components/inscricao/ConsultaInscricao';
import { Turnstile } from '../components/inscricao/Turnstile';
import { TextField, ChoiceField, FileField } from '../components/inscricao/fields';

type Fase = 'form' | 'declined' | 'ineligible' | 'already' | 'success' | 'consulta';
type Errors = Record<string, string>;

// Etapas (CPF PRIMEIRO — antes da LGPD e de qualquer dado).
// Rótulos VISÍVEIS das etapas. "Contribuinte" é só o texto exibido — a etapa
// interna continua sendo S.SINDICAL e o campo do payload é QUER_SE_SINDICALIZAR.
//
// Duas etapas são condicionais, e `montarEtapas` monta rótulos e índices juntos
// a partir das flags:
//  - "Crianças" só existe nos eventos com `pedeCriancas`, entre os dados
//    pessoais/contato e o vínculo empregatício;
//  - "Contribuinte" e "Empresa" somem para quem é `sindicalizado` na base — o
//    vínculo e a empresa já são conhecidos, e vão preenchidos no formulário;
//  - "Holerite" some para quem é `isentoHolerite` (empresa na lista do
//    sindicato). Nada é dito na tela: a etapa simplesmente não existe.
// "Verificação" é sempre a última: a inscrição só é enviada depois do código.
// As chaves das etapas vivem em types/inscricao.ts, porque o rascunho salvo
// também aponta a etapa por chave.

// A etapa de CPF é sempre a primeira, com ou sem a etapa de crianças.
const ETAPA_CPF = 0;

function montarEtapas(
  pedeCriancas: boolean,
  sindicalizado: boolean,
  isentoHolerite: boolean,
  exigeOtp: boolean,
  camposAtivos: string[] | null,
  opcaoEvento: OpcaoEvento | null
): { steps: string[]; S: Record<ChaveEtapa, number> } {
  // Campo desativado na aba Campos do evento não vira pergunta — e a etapa
  // inteira some quando nenhuma das suas perguntas é pedida. Lista nula =
  // backend anterior à v1.7.0: pede tudo, como sempre foi.
  const pede = (campo: string) => camposAtivos === null || camposAtivos.includes(campo);
  // A ordem desta lista É a ordem do wizard; os índices saem dela, em vez de
  // somas de deslocamento — assim uma etapa condicional a mais não desalinha as
  // outras.
  const etapas: { chave: ChaveEtapa; rotulo: string }[] = [
    { chave: 'CPF', rotulo: 'CPF' },
    { chave: 'LGPD', rotulo: 'Consentimento' },
    { chave: 'DADOS', rotulo: 'Seus dados' },
  ];
  if (pedeCriancas) etapas.push({ chave: 'CRIANCAS', rotulo: 'Crianças' });
  if (!sindicalizado) {
    if (pede('quer_sindicalizar')) etapas.push({ chave: 'SINDICAL', rotulo: 'Contribuinte' });
    if (pede('possui_cnpj')) etapas.push({ chave: 'EMPRESA', rotulo: 'Empresa' });
  }
  if (!isentoHolerite && pede('possui_holerite')) {
    etapas.push({ chave: 'HOLERITE', rotulo: 'Holerite' });
  }
  // Escolha única do evento: entra logo antes da Revisão, para a pessoa já ver
  // a opção marcada junto do resto dos dados. Evento sem opções cadastradas não
  // ganha etapa nenhuma.
  if (opcaoEvento) etapas.push({ chave: 'ESCOLHA', rotulo: opcaoEvento.label });
  etapas.push({ chave: 'REVISAO', rotulo: 'Revisão' });
  // Evento configurado sem código de verificação: a etapa não existe e a
  // Revisão é quem conclui a inscrição.
  if (exigeOtp) etapas.push({ chave: 'OTP', rotulo: 'Verificação' });

  // Etapa ausente fica em -1: nunca casa com o `step` atual, então não é
  // renderizada, não é validada e não aparece no Stepper.
  const S: Record<ChaveEtapa, number> = {
    CPF: ETAPA_CPF,
    LGPD: -1,
    DADOS: -1,
    CRIANCAS: -1,
    SINDICAL: -1,
    EMPRESA: -1,
    HOLERITE: -1,
    ESCOLHA: -1,
    REVISAO: -1,
    OTP: -1,
  };
  etapas.forEach((e, i) => {
    S[e.chave] = i;
  });

  return { steps: etapas.map((e) => e.rotulo), S };
}

// Mensagens amigáveis por código de erro do backend.
const MSG_CHECAR: Record<string, string> = {
  cpf_invalido: 'CPF inválido. Confira os números digitados.',
  turnstile_falhou: 'A verificação de segurança falhou. Refaça a verificação e tente novamente.',
  evento_nao_encontrado: 'Evento não encontrado. Verifique o link e tente novamente.',
};
// Erros da etapa de verificação (enviar_otp / validar_otp).
const MSG_OTP: Record<string, string> = {
  // O sindicato desligou o canal na configuração do evento (foi o caso do
  // WhatsApp). A tela já só oferece os habilitados; a mensagem cobre a corrida
  // de alguém que estava com a tela aberta quando a configuração mudou.
  canal_desabilitado:
    'Este canal não está mais disponível para este evento. Recomece a inscrição para usar o canal habilitado.',
  canal_invalido: 'Canal inválido para este evento. Use o canal indicado nesta tela.',
  envio_falhou:
    'Não foi possível enviar o código agora. Tente novamente ou escolha outro canal.',
  turnstile_falhou: 'A verificação de segurança falhou. Refaça a verificação e tente novamente.',
  cpf_invalido: 'CPF inválido. Confira os números digitados.',
  codigo_expirado: 'O código expirou. Peça um novo para concluir.',
  tentativas_excedidas: 'Muitas tentativas. Peça um novo código para concluir.',
  resposta_invalida: 'Resposta inesperada do servidor. Tente novamente.',
};

const MSG_SUBMIT: Record<string, string> = {
  inscricoes_encerradas: 'As inscrições para este evento foram encerradas.',
  turnstile_falhou: 'A verificação de segurança falhou. Refaça a verificação e tente novamente.',
  validacao: 'Alguns dados não passaram na validação. Revise as informações e tente novamente.',
  criancas_invalidas: 'Confira os dados das crianças e tente novamente.',
  otp_nao_validado: 'Confirme o código de verificação para concluir a inscrição.',
  nao_elegivel: 'Este CPF não atende às regras de participação deste evento.',
  evento_nao_encontrado: 'Evento não encontrado. Verifique o link e tente novamente.',
};

export function InscricaoPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();

  // Rascunho da aba (sessionStorage), lido UMA vez, antes do primeiro render:
  // é o que devolve o preenchimento de quem saiu para buscar o código no app de
  // e-mail e voltou com a página recarregada pelo sistema. Null quando não há
  // rascunho, quando ele é de outro evento ou quando o navegador não deixa ler.
  const [rascunho] = useState(() => (slug ? lerRascunho(slug) : null));
  // Falso quando a gravação falha (modo privado, cota, navegador restritivo):
  // aí a tela não promete que os dados ficam salvos.
  const [rascunhoAtivo, setRascunhoAtivo] = useState(true);

  const [evento, setEvento] = useState<Evento | null | undefined>(undefined);
  // Janela de inscrições (status_portal do backend); null = ainda carregando.
  const [aberto, setAberto] = useState<boolean | null>(null);
  const [step, setStep] = useState(ETAPA_CPF);
  // Etapa salva no rascunho, ainda por reencontrar: as etapas são montadas
  // depois que o evento carrega, então a volta ao passo certo espera por isso.
  const [etapaSalva, setEtapaSalva] = useState<ChaveEtapa | null>(rascunho?.etapa ?? null);
  // O anexo do holerite não é serializável e ficou para trás no recarregamento:
  // a etapa do Holerite avisa e pede o arquivo de novo.
  const [avisoHolerite, setAvisoHolerite] = useState(rascunho?.arquivoHolerite === true);
  const [form, setForm] = useState<InscricaoForm>(() => rascunho?.form ?? novoForm());
  const [errors, setErrors] = useState<Errors>({});
  const [fase, setFase] = useState<Fase>('form');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SubmitResult | null>(null);
  const [jaInscrito, setJaInscrito] = useState<CpfCheckResult | null>(null);

  // Modo "completar pendência": quando o CPF já tem inscrição incompleta, o
  // wizard retoma no passo que falta (cnpj → Empresa, holerite → Holerite) e o
  // submit envia só o que falta (ver services/inscricao.ts).
  const [completando, setCompletando] = useState<'cnpj' | 'holerite' | null>(
    rascunho?.completando ?? null
  );
  const [pendProtocolo, setPendProtocolo] = useState(rascunho?.pendProtocolo ?? '');

  // Turnstile: um token para checar_cpf (etapa CPF) e outro para o submit
  // (etapa Revisão). Ambos são de uso único, por isso são independentes.
  const [cpfToken, setCpfToken] = useState('');
  const [cpfResetKey, setCpfResetKey] = useState(0);
  const [erroCpf, setErroCpf] = useState('');

  // Nome do trabalhador na base do sindicato, devolvido pela checagem do CPF.
  // Fica visível na própria etapa do CPF para a pessoa se reconhecer antes de
  // avançar; `cpfChecado` guarda os dígitos já checados para (a) não repetir a
  // chamada no clique seguinte — o token do Turnstile é de uso único — e (b)
  // apagar a saudação assim que o CPF digitado mudar.
  const [nomeAfsys, setNomeAfsys] = useState(rascunho?.nomeAfsys ?? '');
  const [cpfChecado, setCpfChecado] = useState(rascunho?.cpfChecado ?? '');

  // Contatos mascarados do cadastro (mesma resposta da checagem). Exibidos na
  // etapa de contato para a pessoa reconhecer onde pode receber o código. Nunca
  // são comparados aqui com o que ela digita — quem confere é o servidor.
  const [contatosMasc, setContatosMasc] = useState(
    rascunho?.contatosMasc ?? { whatsapp: '', email: '' }
  );

  // Sindicalizado na base do sindicato: tira as etapas de Contribuinte e
  // Empresa do wizard (os dados vêm da própria checagem). O Holerite continua
  // sendo pedido normalmente.
  const [sindicalizado, setSindicalizado] = useState(rascunho?.sindicalizado === true);
  // Isenção de holerite (empresa na lista do sindicato): tira a etapa Holerite.
  const [isentoHolerite, setIsentoHolerite] = useState(rascunho?.isentoHolerite === true);

  // Canais de OTP habilitados NESTE evento, vindos da checagem do CPF. Só eles
  // são oferecidos: o backend recusa os demais com `canal_desabilitado`. Até a
  // checagem responder valem os dois (nenhuma tela de escolha aparece antes).
  const [canaisOtp, setCanaisOtp] = useState<ContatoPreferido[]>(
    rascunho?.canaisOtp ?? CANAIS_OTP_PADRAO
  );
  // O evento exige código de verificação? Vem da checagem do CPF e monta (ou
  // não) a etapa de Verificação. Até a checagem responder vale `true`, que é o
  // comportamento histórico.
  const [otpObrigatorio, setOtpObrigatorio] = useState(rascunho?.otpObrigatorio !== false);
  // Campos habilitados no evento (aba Campos). Null = ainda não sabemos ou o
  // backend não informa: o wizard pede tudo.
  const [opcaoEvento, setOpcaoEvento] = useState<OpcaoEvento | null>(
    rascunho?.opcaoEvento ?? null
  );
  const [camposAtivos, setCamposAtivos] = useState<string[] | null>(
    rascunho?.camposAtivos ?? null
  );
  // Mensagem do sindicato para quem não se enquadra na regra de elegibilidade.
  const [msgNaoElegivel, setMsgNaoElegivel] = useState('');
  // Turnstile da Revisão: só existe quando o evento dispensa o código, porque
  // aí é a Revisão que faz o submit (e o token é de uso único).
  const [revToken, setRevToken] = useState('');
  const [revResetKey, setRevResetKey] = useState(0);
  // Horário em que o comprovante foi emitido no aparelho da pessoa. É o relógio
  // local, não o carimbo do servidor — por isso a tela diz "emitido em".
  const [emitidoEm, setEmitidoEm] = useState('');

  // "Não tenho e-mail": saída para quem não consegue receber o código porque o
  // e-mail é o único canal habilitado. A inscrição é enviada com EMAIL vazio e
  // sem OTP — o backend grava pendente de validação e o sindicato confere.
  const [semEmail, setSemEmail] = useState(rascunho?.semEmail === true);

  // ---- etapa de verificação (OTP) ----
  // Um único Turnstile atende as três chamadas da etapa (enviar, validar e o
  // submit). Como o token é de uso único, cada uma renova o desafio depois de
  // consumi-lo — por isso o submit espera o token novo chegar (concluirPendente).
  const [otpToken, setOtpToken] = useState('');
  const [otpResetKey, setOtpResetKey] = useState(0);
  const [otpFase, setOtpFase] = useState<'envio' | 'codigo'>('envio');
  const [otpCodigo, setOtpCodigo] = useState('');
  const [otpErro, setOtpErro] = useState('');
  const [otpAviso, setOtpAviso] = useState('');
  const [otpEspera, setOtpEspera] = useState(0); // segundos até liberar o reenvio
  const [otpValidado, setOtpValidado] = useState(false);
  const [concluirPendente, setConcluirPendente] = useState(false);
  const [erroSubmit, setErroSubmit] = useState('');

  useEffect(() => {
    window.scrollTo(0, 0);
    if (!slug) return;
    let ativo = true;
    // Os campos do evento entram já aqui: a régua de etapas aparece antes de
    // qualquer digitação, e mostrar etapas que o evento não pede confundiria
    // quem está começando a inscrição.
    Promise.all([
      getEvento(slug),
      inscricoesAbertas(slug),
      camposDoEvento(slug),
      otpDoEvento(slug),
      opcaoDoEvento(slug),
    ]).then(([ev, ok, campos, exigeOtp, opcao]) => {
      if (!ativo) return;
      setEvento(ev);
      setAberto(ok);
      if (campos) setCamposAtivos(campos);
      if (exigeOtp !== null) setOtpObrigatorio(exigeOtp);
      setOpcaoEvento(opcao);
    });
    return () => {
      ativo = false;
    };
  }, [slug]);

  // Contagem regressiva do botão de reenviar (evita disparo em sequência).
  useEffect(() => {
    if (otpEspera <= 0) return;
    const t = setTimeout(() => setOtpEspera((seg) => seg - 1), 1000);
    return () => clearTimeout(t);
  }, [otpEspera]);

  // Código validado: o submit precisa de um token NOVO (o anterior foi gasto no
  // validar_otp). Assim que o desafio renovado responde, a inscrição segue.
  useEffect(() => {
    if (!concluirPendente || !otpToken) return;
    setConcluirPendente(false);
    void enviar(otpToken);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [concluirPendente, otpToken]);

  // Rede de segurança: se o Turnstile não devolver token, libera o botão em vez
  // de deixar a pessoa presa em "Concluindo…".
  useEffect(() => {
    if (!concluirPendente) return;
    const t = setTimeout(() => {
      setConcluirPendente(false);
      setBusy(false);
      setOtpErro(
        'A verificação de segurança demorou a responder. Toque em "Concluir inscrição" para tentar de novo.'
      );
    }, 15000);
    return () => clearTimeout(t);
  }, [concluirPendente]);

  const pedeCriancas = evento?.pedeCriancas === true;
  const { steps: STEPS, S } = useMemo(
    () =>
      montarEtapas(
        pedeCriancas,
        sindicalizado,
        isentoHolerite,
        otpObrigatorio,
        camposAtivos,
        opcaoEvento
      ),
    [pedeCriancas, sindicalizado, isentoHolerite, otpObrigatorio, camposAtivos, opcaoEvento]
  );

  // Atalho local: o evento pede este campo?
  const pedeCampo = (campo: string) => camposAtivos === null || camposAtivos.includes(campo);

  const semCnpj = form.temCnpj === 'Não';

  // CPF já checado no backend e saudação na tela: o próximo "Avançar" apenas
  // confirma. Não repete a chamada — e por isso também não exige um token novo
  // (o anterior já foi consumido e pode até ter expirado na leitura do nome).
  const cpfJaChecado = !!cpfChecado && cpfChecado === onlyDigits(form.cpf);

  // Canal escolhido para receber o código, e se o cadastro tem algum contato
  // para mostrar mascarado (sem nenhum, a etapa aparece como sempre foi).
  const prefereEmail = form.contatoPreferido === 'email';
  // Com os dois canais habilitados, a pessoa escolhe (comportamento de sempre).
  // Com um só, não há o que escolher: a tela vai direto ao campo dele.
  const escolheCanal = canaisOtp.length > 1;
  // E-mail como ÚNICO canal é o caso que exige a saída "Não tenho e-mail":
  // sem ele a pessoa não receberia o código e ficaria impedida de se inscrever.
  const soEmail = !escolheCanal && canaisOtp[0] === 'email';
  const temContatosMasc = !!(contatosMasc.whatsapp || contatosMasc.email);
  // Holerite pulado por "sem CNPJ" continua na régua, apenas marcado. Quando a
  // etapa nem existe (isento), não há o que marcar.
  const skipped = useMemo(
    () => (semCnpj && S.HOLERITE >= 0 ? [S.HOLERITE] : []),
    [semCnpj, S]
  );

  // Volta ao passo onde a pessoa estava. A etapa é reencontrada pela CHAVE, não
  // pelo índice, porque o índice depende de quais etapas condicionais existem —
  // e elas só são conhecidas depois que o evento carrega.
  useEffect(() => {
    if (!etapaSalva || evento === undefined || aberto === null) return;
    const alvo = S[etapaSalva];
    setEtapaSalva(null);
    // Etapa que não existe nesta montagem (rascunho velho, evento reconfigurado):
    // recomeçar pelo CPF é melhor que parar num passo inválido.
    if (alvo < 0) return;
    // O arquivo do holerite não atravessa o recarregamento. Em vez de concluir
    // em silêncio uma inscrição que perdeu o anexo, volta para a etapa dele.
    if (avisoHolerite && S.HOLERITE >= 0 && alvo > S.HOLERITE) {
      setStep(S.HOLERITE);
      return;
    }
    setStep(alvo);
  }, [etapaSalva, evento, aberto, S, avisoHolerite]);

  // Grava o rascunho a cada mudança do que importa. Só enquanto o wizard está de
  // fato em preenchimento: desfechos (sucesso, já inscrito, recusa da LGPD)
  // apagam o rascunho, e enquanto a etapa salva não foi reencontrada o `step`
  // ainda é o inicial — gravar aqui apagaria justamente o passo a restaurar.
  useEffect(() => {
    if (!slug || fase !== 'form' || etapaSalva) return;
    // Sem CPF não há preenchimento que valha a pena guardar.
    if (form.cpf.trim() === '') return;
    const etapa = (Object.keys(S) as ChaveEtapa[]).find((chave) => S[chave] === step);
    if (!etapa) return;
    const gravou = salvarRascunho({
      slug,
      etapa,
      form,
      arquivoHolerite: form.holeriteArquivo !== null,
      cpfChecado,
      nomeAfsys,
      contatosMasc,
      sindicalizado,
      isentoHolerite,
      canaisOtp,
      otpObrigatorio,
      camposAtivos,
      opcaoEvento,
      semEmail,
      completando,
      pendProtocolo,
    });
    if (!gravou) setRascunhoAtivo(false);
  }, [
    slug,
    fase,
    etapaSalva,
    step,
    S,
    form,
    cpfChecado,
    nomeAfsys,
    contatosMasc,
    sindicalizado,
    isentoHolerite,
    canaisOtp,
    semEmail,
    completando,
    pendProtocolo,
  ]);

  function set<K extends keyof InscricaoForm>(key: K, value: InscricaoForm[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: '' }));
  }

  // ---- crianças/dependentes ----
  // Recebe um patch parcial (ex.: { nome: 'Ana' }) para alterar um campo de uma
  // criança sem tocar nas demais. Os erros são indexados por posição + campo.
  function setCrianca(i: number, patch: Partial<CriancaForm>) {
    setForm((f) => ({
      ...f,
      criancas: f.criancas.map((c, idx) => (idx === i ? { ...c, ...patch } : c)),
    }));
    const campos = Object.keys(patch);
    setErrors((e) => {
      const limpo = { ...e };
      for (const campo of campos) limpo[`crianca_${i}_${campo}`] = '';
      return limpo;
    });
  }

  function adicionarCrianca() {
    setForm((f) =>
      f.criancas.length >= MAX_CRIANCAS ? f : { ...f, criancas: [...f.criancas, novaCrianca()] }
    );
  }

  function removerCrianca(i: number) {
    setForm((f) => ({ ...f, criancas: f.criancas.filter((_, idx) => idx !== i) }));
    // Os erros são indexados por posição: remover no meio da lista deslocaria
    // as mensagens para a criança errada. Limpar é mais simples que remapear.
    setErrors({});
  }

  // Guarda os canais habilitados e mantém a preferência dentro deles: com um
  // único canal habilitado é ele que passa a valer, sem perguntar nada.
  function aplicarCanais(canais?: ContatoPreferido[]) {
    const lista = canais && canais.length > 0 ? canais : CANAIS_OTP_PADRAO;
    setCanaisOtp(lista);
    setSemEmail(false);
    setForm((f) => (lista.includes(f.contatoPreferido) ? f : { ...f, contatoPreferido: lista[0] }));
  }

  function renovarCpfTurnstile() {
    setCpfToken('');
    setCpfResetKey((k) => k + 1);
  }

  // Trocar o CPF invalida a checagem anterior: some com a saudação (o nome era
  // de outro CPF) e renova o desafio, já que o token anterior foi consumido.
  function alterarCpf(valor: string) {
    set('cpf', maskCPF(valor));
    if (!cpfChecado) return;
    setNomeAfsys('');
    setCpfChecado('');
    setContatosMasc({ whatsapp: '', email: '' });
    // Desfaz só o que a checagem preencheu sozinha: as etapas de vínculo voltam
    // a existir e passam a ser respondidas para o CPF novo.
    if (sindicalizado) {
      setSindicalizado(false);
      setForm((f) => ({ ...f, temCnpj: '', cnpj: '', empresaNome: '' }));
    }
    setIsentoHolerite(false);
    // Os canais são do evento, mas quem os traz é a checagem: sem ela, volta ao
    // padrão — e nenhuma escolha de canal aparece antes da próxima checagem.
    setCanaisOtp(CANAIS_OTP_PADRAO);
    setSemEmail(false);
    setErroCpf('');
    // O rascunho era do CPF anterior. O efeito de gravação recria um novo assim
    // que houver o que guardar do CPF novo.
    limparRascunho();
    renovarCpfTurnstile();
  }

  if (evento === undefined || aberto === null) {
    return (
      <div>
        <Nav />
        <div className="wrap" style={{ padding: '80px 22px', color: 'var(--muted)' }}>Carregando…</div>
      </div>
    );
  }
  if (evento === null) {
    return (
      <div>
        <Nav />
        <div className="wrap" style={{ padding: '80px 22px' }}>
          <h1 style={{ fontFamily: 'var(--display)', marginBottom: 16 }}>Evento não encontrado</h1>
          <button className="back" onClick={() => navigate('/')}>← Voltar aos eventos</button>
        </div>
      </div>
    );
  }

  // Acesso direto à URL do wizard com as inscrições fora do prazo: mostra o
  // desfecho no lugar do formulário (o backend também recusaria o submit).
  if (!aberto) {
    return (
      <Shell evento={evento}>
        <div className="wz-final">
          <div className="wz-final-ico">⏳</div>
          <h2>Inscrições encerradas</h2>
          <p>
            O prazo de inscrição deste evento terminou. Acompanhe o portal para as próximas
            oportunidades.
          </p>
          <button className="wz-btn" onClick={() => navigate(`/evento/${evento.slug}`)}>
            Voltar ao evento
          </button>
        </div>
      </Shell>
    );
  }

  // ---- validação por etapa ----
  function validar(): boolean {
    const e: Errors = {};
    if (step === S.CPF) {
      if (!isValidCPF(form.cpf)) e.cpf = 'Informe um CPF válido.';
    } else if (step === S.DADOS) {
      if (pedeCampo('nome_completo') && form.nomeCompleto.trim().length < 3) {
        e.nomeCompleto = 'Informe seu nome completo.';
      }
      // Obrigatório é o canal HABILITADO em que a pessoa vai receber o código;
      // o outro segue opcional, mas se preenchido precisa ter formato válido.
      // NÃO conferimos aqui contra a máscara do cadastro — divergência é tratada
      // no servidor. Exceção: quem marcou "Não tenho e-mail" (só possível quando
      // o e-mail é o único canal) não tem canal para receber o código, então
      // nenhum contato é exigido — a inscrição vai para conferência do sindicato.
      const exigeEmail = prefereEmail && !semEmail;
      if (exigeEmail) {
        if (form.email.trim() === '') {
          e.email = 'Informe o e-mail onde você quer receber o código.';
        } else if (!isValidEmail(form.email)) {
          e.email = 'Informe um e-mail válido.';
        }
      } else if (form.email.trim() !== '' && !isValidEmail(form.email)) {
        e.email = 'Informe um e-mail válido.';
      }
      if (!prefereEmail) {
        if (!isValidPhone(form.whatsapp)) {
          e.whatsapp = 'Informe o WhatsApp onde você quer receber o código, com DDD.';
        }
      } else if (form.whatsapp.trim() !== '' && !isValidPhone(form.whatsapp)) {
        e.whatsapp = 'Informe um WhatsApp válido com DDD.';
      }
      if (pedeCampo('cidade') && form.cidade.trim().length < 2) {
        e.cidade = 'Informe sua cidade.';
      }
    } else if (step === S.CRIANCAS) {
      // Mesmas regras da edição pela consulta (types/inscricao.ts).
      Object.assign(e, validarCriancas(form.criancas));
    } else if (step === S.SINDICAL) {
      if (!form.querSindicalizar) e.querSindicalizar = 'Selecione uma opção.';
    } else if (step === S.EMPRESA) {
      if (!form.temCnpj) e.temCnpj = 'Selecione uma opção.';
      if (form.temCnpj === 'Sim') {
        if (!isValidCNPJ(form.cnpj)) e.cnpj = 'Informe um CNPJ válido.';
        if (form.empresaNome.trim().length < 2) e.empresaNome = 'Informe o nome da empresa.';
      }
    } else if (step === S.HOLERITE) {
      // Só a escolha Sim/Não é obrigatória. Responder "Sim" sem anexar NÃO
      // bloqueia o envio — o backend grava como PENDENTE HOLERITE.
      if (!form.possuiHolerite) e.possuiHolerite = 'Selecione uma opção.';
    } else if (step === S.ESCOLHA) {
      // A obrigatoriedade vem do evento (aba Campos). Quando é opcional, seguir
      // sem marcar nada é válido.
      if (opcaoEvento?.obrigatorio && !form.opcaoEscolhida) {
        e.opcaoEscolhida = 'Selecione uma opção.';
      }
    }
    setErrors(e);
    return Object.keys(e).length === 0;
  }

  async function avancar() {
    if (!validar()) return;

    // Etapa CPF: consulta o backend antes de qualquer coleta de dados.
    if (step === S.CPF) {
      // O clique agora é o "sim, sou eu": segue sem repetir a chamada.
      if (cpfJaChecado) {
        setStep(S.LGPD);
        return;
      }
      setErroCpf('');
      setBusy(true);
      try {
        const r = await checarCpf(form.cpf, evento!.slug, cpfToken);
        // Regra de elegibilidade do evento: encerra aqui, antes de qualquer
        // coleta. A resposta não traz nome nem contato neste caso.
        if (r.elegivel === false) {
          limparRascunho();
          setMsgNaoElegivel(r.mensagemNaoElegivel || '');
          setFase('ineligible');
          window.scrollTo(0, 0);
          return;
        }
        if (r.found) {
          // Inscrição completa (INSCRITO) → bloqueia.
          limparRascunho(); // não há wizard a retomar
          setJaInscrito(r);
          setFase('already');
          window.scrollTo(0, 0);
          return;
        }
        if (r.pendencia === 'cnpj' || r.pendencia === 'holerite') {
          // Inscrição pendente → retoma direto no passo que falta. O CPF já
          // está no form; o consentimento LGPD foi dado na inscrição original
          // (marcamos lgpd=true só por consistência local — não é reenviado).
          setCompletando(r.pendencia);
          setPendProtocolo(r.protocolo || '');
          aplicarCanais(r.canaisOtp);
          setOtpObrigatorio(r.otpObrigatorio !== false);
          setCamposAtivos(r.camposAtivos ?? null);
          setForm((f) => ({ ...f, lgpd: true }));
          setStep(r.pendencia === 'cnpj' ? S.EMPRESA : S.HOLERITE);
          window.scrollTo(0, 0);
          return;
        }
        setContatosMasc({ whatsapp: r.whatsappMasc || '', email: r.emailMasc || '' });
        setOtpObrigatorio(r.otpObrigatorio !== false);
        setCamposAtivos(r.camposAtivos ?? null);
        // Canais habilitados no evento: com um só, ele já vira a preferência e
        // nenhuma escolha é apresentada daqui para a frente.
        aplicarCanais(r.canaisOtp);

        // Sindicalizado: Contribuinte e Empresa saem do wizard, e o que elas
        // coletariam vem da base. Sem CNPJ/empresa na resposta, o campo fica
        // vazio — nada é inventado e a pessoa não volta às etapas puladas.
        setIsentoHolerite(r.isentoHolerite === true);
        setSindicalizado(r.sindicalizado === true);
        if (r.sindicalizado === true) {
          setForm((f) => ({
            ...f,
            temCnpj: 'Sim',
            cnpj: r.cnpjAfsys ? maskCNPJ(r.cnpjAfsys) : '',
            empresaNome: r.empresaAfsys || '',
          }));
        }
        // Novo CPF. Com nome na base, para nesta etapa para a pessoa se
        // reconhecer (avança no próximo clique); sem nome — não associada ou
        // consulta indisponível — segue direto, sem alerta nenhum.
        if (r.nomeAfsys) {
          setNomeAfsys(r.nomeAfsys);
          setCpfChecado(onlyDigits(form.cpf));
          return;
        }
        setStep(S.LGPD); // segue para o consentimento
      } catch (err) {
        const code = err instanceof Error ? err.message : '';
        setErroCpf(MSG_CHECAR[code] || 'Não foi possível checar seu CPF agora. Tente novamente.');
        renovarCpfTurnstile(); // token foi consumido; renova o desafio
      } finally {
        setBusy(false);
      }
      return;
    }

    // Completar pendência (ENCADEADO): ordem natural CNPJ → Holerite → Inscrito.
    //  - pendência "cnpj": passo Empresa → Holerite → Revisão (os DOIS passos).
    //  - pendência "holerite": passo Holerite → Revisão (só o holerite).
    if (completando) {
      // Após o CNPJ (passo Empresa) ainda falta o holerite: NÃO pular para a Revisão.
      if (step === S.EMPRESA) {
        setStep(S.HOLERITE);
        return;
      }
      // Holerite preenchido (em ambas as pendências) → segue para a Revisão.
      if (step === S.HOLERITE) {
        setStep(S.REVISAO);
        return;
      }
    }

    // Empresa sem CNPJ → pula Holerite, vai direto à Revisão.
    if (step === S.EMPRESA && semCnpj) {
      setStep(S.REVISAO);
      return;
    }

    // Evento sem código de verificação: a Revisão é a última etapa e o botão
    // envia a inscrição, com o token do Turnstile da própria Revisão.
    if (step === S.REVISAO && !otpObrigatorio) {
      if (!revToken) return;
      await enviar(revToken);
      return;
    }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
  }

  function voltar() {
    // Sair da Revisão descarta o desafio em tela: o token é de uso único e
    // pode ter expirado quando a pessoa voltar.
    if (step === S.REVISAO && !otpObrigatorio) {
      setRevToken('');
      setRevResetKey((k) => k + 1);
    }
    // Da Verificação a volta é sempre para a Revisão — vale também no modo
    // completar pendência, que não tem passo próprio depois dela.
    if (step === S.OTP) {
      setStep(S.REVISAO);
      return;
    }

    // Modo completar pendência (encadeado). Voltar percorre o inverso do avançar:
    //  cnpj:     Revisão → Holerite → Empresa → CPF (sai do modo)
    //  holerite: Revisão → Holerite → CPF (sai do modo)
    if (completando) {
      // Em ambas as pendências, o passo imediatamente antes da Revisão é o Holerite.
      if (step === S.REVISAO) {
        setStep(S.HOLERITE);
        return;
      }
      // Na pendência cnpj, o Holerite volta ao passo Empresa (CNPJ).
      if (completando === 'cnpj' && step === S.HOLERITE) {
        setStep(S.EMPRESA);
        return;
      }
      // Do primeiro passo da pendência, volta ao CPF e sai do modo completar.
      setCompletando(null);
      renovarCpfTurnstile();
      setStep(S.CPF);
      return;
    }

    // Da Revisão, se pulou holerite, volta para Empresa.
    if (step === S.REVISAO && semCnpj) {
      setStep(S.EMPRESA);
      return;
    }
    const alvo = Math.max(step - 1, 0);
    if (alvo === S.CPF) renovarCpfTurnstile(); // token anterior já foi usado
    setStep(alvo);
  }

  function escolherHolerite(file: File | null) {
    if (file) {
      const erro = validarHolerite(file);
      if (erro) {
        setErrors((e) => ({ ...e, holerite: erro }));
        set('holeriteArquivo', null);
        set('holeriteNome', '');
        return;
      }
    }
    set('holeriteArquivo', file);
    set('holeriteNome', file ? file.name : '');
    setErrors((e) => ({ ...e, holerite: '' }));
    if (file) setAvisoHolerite(false);
  }

  // ---- etapa de verificação (OTP) ----

  function renovarOtpTurnstile() {
    setOtpToken('');
    setOtpResetKey((k) => k + 1);
  }

  // Contato do canal escolhido, como vai para o servidor e para o formulário.
  const destinoOtp = prefereEmail ? form.email.trim() : onlyDigits(form.whatsapp);

  function destinoValido(): boolean {
    return prefereEmail ? isValidEmail(form.email) : isValidPhone(form.whatsapp);
  }

  // Trocar de canal invalida o código já enviado: volta ao passo do envio.
  function trocarCanalOtp(canal: 'whatsapp' | 'email') {
    set('contatoPreferido', canal);
    setOtpFase('envio');
    setOtpCodigo('');
    setOtpErro('');
    setOtpAviso('');
    setOtpValidado(false);
  }

  // Caminho "Não tenho e-mail" — só existe quando o e-mail é o único canal
  // habilitado. Zera o e-mail (o submit vai com EMAIL vazio) e desarma a etapa
  // de código: a inscrição é enviada sem OTP, pendente da conferência do
  // sindicato.
  function marcarSemEmail() {
    setSemEmail(true);
    set('email', '');
    setOtpFase('envio');
    setOtpCodigo('');
    setOtpErro('');
    setOtpAviso('');
    setOtpValidado(false);
  }

  function voltarAoEmail() {
    setSemEmail(false);
    setOtpErro('');
    setOtpAviso('');
  }

  async function pedirCodigo(reenvio: boolean) {
    if (!destinoValido()) {
      setOtpErro(
        prefereEmail
          ? 'Informe um e-mail válido para receber o código.'
          : 'Informe um WhatsApp válido com DDD para receber o código.'
      );
      return;
    }
    setOtpErro('');
    setOtpAviso('');
    setBusy(true);
    try {
      const r = await enviarOtp(form.cpf, evento!.slug, form.contatoPreferido, destinoOtp, otpToken);
      setOtpFase('codigo');
      setOtpCodigo('');
      setOtpEspera(60); // janela curta antes de liberar o reenvio
      setOtpAviso(
        `Código ${reenvio ? 'reenviado' : 'enviado'}${
          r.validadeMin ? ` — vale por ${r.validadeMin} minutos` : ''
        }.`
      );
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setOtpErro(MSG_OTP[code] || 'Não foi possível enviar o código agora. Tente novamente.');
    } finally {
      renovarOtpTurnstile(); // token consumido pela chamada (deu certo ou não)
      setBusy(false);
    }
  }

  async function validarEConcluir() {
    if (otpCodigo.length !== OTP_TAMANHO) {
      setOtpErro(`Digite os ${OTP_TAMANHO} dígitos do código.`);
      return;
    }
    setOtpErro('');
    setOtpAviso('');
    setBusy(true);
    try {
      const r = await validarOtp(form.cpf, evento!.slug, otpCodigo, otpToken);
      renovarOtpTurnstile();

      if (r.ok) {
        // Segue direto para o envio, assim que o token novo chegar.
        setOtpValidado(true);
        setConcluirPendente(true);
        return;
      }

      if (r.erro === 'codigo_invalido' && typeof r.restantes === 'number') {
        setOtpErro(
          r.restantes > 0
            ? `Código incorreto. ${r.restantes} ${
                r.restantes === 1 ? 'tentativa restante' : 'tentativas restantes'
              }.`
            : 'Código incorreto. Peça um novo código.'
        );
      } else {
        setOtpErro(MSG_OTP[r.erro || ''] || 'Código incorreto. Confira e tente novamente.');
      }
      // Expirado ou sem tentativas: só um código novo resolve.
      if (r.erro === 'codigo_expirado' || r.erro === 'tentativas_excedidas') {
        setOtpFase('envio');
        setOtpCodigo('');
      }
      setBusy(false);
    } catch {
      renovarOtpTurnstile();
      setOtpErro('Não foi possível validar o código agora. Tente novamente.');
      setBusy(false);
    }
  }

  async function enviar(token: string) {
    setErroSubmit('');
    setBusy(true);
    try {
      const r = await submitInscricao(form, evento!, token, completando);
      // Inscrição gravada: o rascunho perdeu a razão de existir e some agora,
      // sem esperar o fechamento da aba.
      limparRascunho();
      if (r.jaInscrito) {
        setJaInscrito({ found: true, protocolo: r.protocolo, status: r.status });
        setFase('already');
      } else {
        setResult(r);
        setEmitidoEm(
          new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
        );
        setFase('success');
      }
      window.scrollTo(0, 0);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'otp_nao_validado') {
        // A verificação caducou entre validar e enviar: recomeça pelo código.
        setOtpValidado(false);
        setOtpFase('envio');
        setOtpCodigo('');
        setStep(S.OTP);
        setOtpErro('Sua verificação expirou. Peça um novo código para concluir.');
      } else {
        setErroSubmit(
          MSG_SUBMIT[code] ||
            'Não foi possível enviar sua inscrição agora. Verifique a conexão e tente novamente.'
        );
      }
      // Token consumido pelo submit: renova o desafio da etapa em que a
      // pessoa está (Revisão, quando o evento dispensa o código).
      if (otpObrigatorio) {
        renovarOtpTurnstile();
      } else {
        setRevToken('');
        setRevResetKey((k) => k + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  // ---------- telas de desfecho ----------
  if (fase === 'declined') {
    return (
      <Shell evento={evento}>
        <div className="wz-final">
          <div className="wz-final-ico">🤝</div>
          <h2>Tudo bem!</h2>
          <p>
            Entendemos sua decisão. Sem o consentimento não podemos seguir com a inscrição, mas você
            pode voltar quando quiser.
          </p>
          <button className="wz-btn" onClick={() => navigate(`/evento/${evento.slug}`)}>
            Voltar ao evento
          </button>
        </div>
      </Shell>
    );
  }

  // Regra de elegibilidade do evento: a mensagem é a que o sindicato escreveu
  // na configuração; o texto genérico só aparece se o campo ficou em branco.
  if (fase === 'ineligible') {
    return (
      <Shell evento={evento}>
        <div className="wz-final">
          <div className="wz-final-ico">🙏</div>
          <h2>Não foi possível inscrever</h2>
          <p className="wz-msg-sindicato">
            {msgNaoElegivel ||
              'Este CPF não atende às regras de participação deste evento. Procure o sindicato para verificar o seu cadastro.'}
          </p>
          <button className="wz-btn" onClick={() => navigate(`/evento/${evento.slug}`)}>
            Voltar ao evento
          </button>
        </div>
      </Shell>
    );
  }

  // Consulta/edição da inscrição existente. Vive num componente próprio: é um
  // fluxo com etapas e chamadas próprias, que só compartilha a casca e o CPF.
  if (fase === 'consulta') {
    return (
      <Shell evento={evento}>
        <ConsultaInscricao
          evento={evento}
          cpf={form.cpf}
          onSair={() => {
            setFase('already');
            window.scrollTo(0, 0);
          }}
        />
      </Shell>
    );
  }

  if (fase === 'already' && jaInscrito) {
    return (
      <Shell evento={evento}>
        <div className="wz-final">
          <div className="wz-final-ico">✅</div>
          <h2>Você já está inscrito</h2>
          <p>Encontramos uma inscrição com este CPF para este evento.</p>
          {jaInscrito.protocolo && (
            <div className="wz-proto">Protocolo: <b>{jaInscrito.protocolo}</b></div>
          )}
          {(jaInscrito.dataHoraInscricao || jaInscrito.dataInscricao) && (
            <p className="wz-status-line">
              Inscrição realizada em {jaInscrito.dataHoraInscricao || jaInscrito.dataInscricao}.
            </p>
          )}
          {jaInscrito.status && <p className="wz-status-line">Status: {jaInscrito.status}</p>}
          <button className="wz-btn" onClick={() => setFase('consulta')}>
            Ver minha inscrição
          </button>
          <button
            className="wz-btn-ghost wz-final-alt"
            onClick={() => navigate(`/evento/${evento.slug}`)}
          >
            Voltar ao evento
          </button>
        </div>
      </Shell>
    );
  }

  if (fase === 'success' && result) {
    const pendente =
      result.status === 'PENDENTE HOLERITE' || result.status === 'PENDENCIA CNPJ';
    // Sem e-mail não houve verificação por código: a inscrição fica aguardando a
    // conferência do sindicato, e a tela não pode prometer confirmação automática.
    const msg =
      result.status === 'PENDENTE HOLERITE'
        ? 'Recebemos seus dados. Falta apenas o holerite para concluir — você pode enviá-lo depois, sem pressa.'
        : result.status === 'PENDENCIA CNPJ'
        ? 'Recebemos seus dados. Sua inscrição ficou com pendência de CNPJ — assim que tiver o CNPJ, é só nos enviar.'
        : semEmail
        ? 'Recebemos sua inscrição. Como você não tem e-mail, não foi possível enviar o código de verificação: o sindicato vai conferir seus dados antes de confirmar.'
        : 'Inscrição confirmada! Nos vemos no evento.';
    return (
      <Shell evento={evento}>
        <div className="wz-final">
          <div className="wz-final-ico wz-no-print">{pendente || semEmail ? '📝' : '🎉'}</div>

          {/* Bloco do comprovante: é o único conteúdo que vai para a impressão
              (ver @media print no index.css), para a pessoa salvar em PDF. */}
          <div id="wz-comprovante" className="wz-comprovante">
            <h2>{evento.titulo}</h2>
            {result.protocolo && (
              <div className="wz-proto">Protocolo: <b>{result.protocolo}</b></div>
            )}
            <ul className="wz-comprovante-dados">
              {/* Sem o campo de nome, vale o do cadastro (já mascarado). */}
              {(form.nomeCompleto || nomeAfsys) && (
                <li><span>Nome</span><b>{form.nomeCompleto || nomeAfsys}</b></li>
              )}
              <li><span>CPF</span><b>{form.cpf}</b></li>
              {opcaoEvento && form.opcaoEscolhida && (
                <li><span>{opcaoEvento.label}</span><b>{form.opcaoEscolhida}</b></li>
              )}
              {result.status && <li><span>Situação</span><b>{result.status}</b></li>}
              {emitidoEm && <li><span>Emitido em</span><b>{emitidoEm}</b></li>}
            </ul>
            <p className="wz-status-line">{msg}</p>
          </div>

          {semEmail && pendente && (
            <p className="wz-status-line wz-no-print">
              Sua inscrição também será conferida pelo sindicato, já que não foi possível enviar o
              código de verificação.
            </p>
          )}

          {/* Sem código de verificação não há comprovante no WhatsApp nem no
              e-mail: a tela é o comprovante, e isso precisa ficar claro. */}
          {!otpObrigatorio && (
            <p className="wz-guarde wz-no-print">
              Guarde este protocolo. Tire um print ou salve o PDF — não enviaremos cópia por
              WhatsApp ou e-mail.
            </p>
          )}

          <button className="wz-btn wz-no-print" onClick={() => window.print()}>
            Salvar em PDF
          </button>
          <button
            className="wz-btn-ghost wz-final-alt wz-no-print"
            onClick={() => navigate('/')}
          >
            Concluir
          </button>
        </div>
      </Shell>
    );
  }

  // Campos de contato da etapa "Seus dados". Ficam aqui porque a ORDEM deles
  // segue o canal escolhido (o escolhido primeiro, logo abaixo da escolha) e o
  // rótulo muda para marcar qual é o opcional.
  const campoWhatsapp = (
    <TextField
      key="whatsapp"
      label={'WhatsApp / Celular' + (prefereEmail ? ' (opcional)' : '')}
      value={form.whatsapp}
      onChange={(v) => set('whatsapp', maskPhone(v))}
      placeholder="(00) 00000-0000"
      inputMode="tel"
      error={errors.whatsapp}
      hint={
        semEmail ? 'Sem e-mail, é por aqui que o sindicato vai falar com você.' : undefined
      }
    />
  );

  const campoEmail = (
    <TextField
      key="email"
      label={'E-mail' + (prefereEmail ? '' : ' (opcional)')}
      value={form.email}
      onChange={(v) => set('email', v)}
      placeholder="voce@exemplo.com"
      inputMode="email"
      error={errors.email}
      hint={prefereEmail ? undefined : 'Usamos para enviar avisos sobre a inscrição.'}
    />
  );

  // ---------- formulário (etapas) ----------
  return (
    <Shell
      evento={evento}
      aside={
        <>
          <Stepper steps={STEPS} current={step} skipped={skipped} />
          {periodoInscricoes(evento) && (
            <div className="wz-side-foot">
              <div className="row">
                <span className="k">Inscrições</span>
                <span className="v">{periodoInscricoes(evento)}</span>
              </div>
            </div>
          )}
        </>
      }
    >
      <div className="wz-panel">
        {step === S.CPF && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Qual o seu CPF?</h3>
            <p className="wz-lgpd">
              Vamos começar pelo seu CPF para verificar se você já tem inscrição neste evento.
            </p>
            <TextField
              label="CPF"
              value={form.cpf}
              onChange={alterarCpf}
              placeholder="000.000.000-00"
              inputMode="numeric"
              error={errors.cpf}
              autoFocus
            />

            <div className="wz-verify">
              <span className="wz-label">Verificação de segurança</span>
              <Turnstile
                resetKey={cpfResetKey}
                onVerify={(t) => setCpfToken(t)}
                onExpire={() => setCpfToken('')}
              />
            </div>

            {nomeAfsys && (
              <div className="wz-note wz-hello">
                <b>Olá, {nomeAfsys}.</b>
                Encontramos seu cadastro no sindicato.
              </div>
            )}

            {erroCpf && <p className="wz-err wz-err-block">{erroCpf}</p>}
          </div>
        )}

        {step === S.LGPD && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Consentimento (LGPD)</h3>
            <p className="wz-lgpd">
              Antes de iniciarmos, precisamos do seu consentimento para o cumprimento da Lei Geral de
              Proteção de Dados (LGPD). Ao fornecer seus dados pessoais, você autoriza o tratamento
              dessas informações para fins de atendimento e prestação de serviços oferecidos pelo
              sindicato, em conformidade com a Lei nº 13.709/2018.
            </p>
            <p className="wz-step-q">Você autoriza seguir com a inscrição?</p>
            <div className="wz-choices">
              <button
                type="button"
                className="wz-choice"
                onClick={() => {
                  limparRascunho(); // sem consentimento, nada do que foi digitado fica
                  setFase('declined');
                }}
              >
                Não autorizo
              </button>
              <button
                type="button"
                className="wz-choice on-cta"
                onClick={() => {
                  set('lgpd', true);
                  setStep(S.DADOS);
                }}
              >
                Autorizo
              </button>
            </div>
            <button className="wz-btn-ghost wz-back-lgpd" onClick={voltar} disabled={busy}>
              ← Voltar ao CPF
            </button>
          </div>
        )}

        {step === S.DADOS && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Seus dados</h3>
            <p className="wz-lgpd">
              {semEmail
                ? 'Confirme seus dados. Sem e-mail, sua inscrição será conferida pelo sindicato antes de ser confirmada.'
                : !otpObrigatorio
                ? 'Informe o contato para o sindicato falar com você sobre a inscrição.'
                : 'Confirme o contato onde você quer receber o código de verificação.'}
            </p>

            {/* O nome só é pedido quando o evento pede. Caso contrário, o
                cadastro do sindicato já tem o dado e a tela apenas confirma
                quem é — abreviado, como o backend devolve. */}
            {pedeCampo('nome_completo') ? (
              <TextField
                label="Nome completo"
                value={form.nomeCompleto}
                onChange={(v) => set('nomeCompleto', v)}
                placeholder="Seu nome completo"
                error={errors.nomeCompleto}
                autoFocus
              />
            ) : (
              nomeAfsys && (
                <div className="wz-field">
                  <span className="wz-label">Nome</span>
                  <ul className="wz-review">
                    <li>
                      <span className="rk">Cadastro</span>
                      <span className="rv">{nomeAfsys}</span>
                    </li>
                  </ul>
                </div>
              )
            )}

            {/* Canais do cadastro, sempre mascarados. Só aparecem quando o
                backend devolveu algum; sem nenhum, a pessoa informa do zero. */}
            {temContatosMasc && (
              <div className="wz-field">
                <span className="wz-label">Contatos no seu cadastro</span>
                <ul className="wz-review">
                  {contatosMasc.whatsapp && (
                    <li>
                      <span className="rk">WhatsApp</span>
                      <span className="rv">{contatosMasc.whatsapp}</span>
                    </li>
                  )}
                  {contatosMasc.email && (
                    <li>
                      <span className="rk">E-mail</span>
                      <span className="rv">{contatosMasc.email}</span>
                    </li>
                  )}
                </ul>
              </div>
            )}

            {/* Com os dois canais habilitados a pessoa escolhe, como sempre foi.
                Com um só, não há escolha: a tela diz por onde o código vem. */}
            {escolheCanal ? (
              <ChoiceField
                label={
                  otpObrigatorio
                    ? 'Onde você quer receber o código de verificação?'
                    : 'Qual o seu contato principal?'
                }
                options={['WhatsApp', 'E-mail']}
                value={prefereEmail ? 'E-mail' : 'WhatsApp'}
                onChange={(v) => set('contatoPreferido', v === 'E-mail' ? 'email' : 'whatsapp')}
              />
            ) : (
              !semEmail &&
              otpObrigatorio && (
                <p className="wz-note">
                  {prefereEmail
                    ? 'Neste evento o código de verificação é enviado por e-mail.'
                    : 'Neste evento o código de verificação é enviado pelo WhatsApp.'}
                </p>
              )
            )}

            {/* O campo do canal escolhido vem logo abaixo da escolha; o outro
                continua disponível, como opcional. Quem marcou "Não tenho
                e-mail" não vê o campo de e-mail — ele vai vazio no envio. */}
            {prefereEmail ? (
              <>
                {!semEmail && campoEmail}
                {campoWhatsapp}
              </>
            ) : (
              <>
                {campoWhatsapp}
                {campoEmail}
              </>
            )}

            {/* Saída para quem não tem e-mail — só quando o e-mail é o ÚNICO
                canal habilitado. Havendo WhatsApp, a pessoa usa o WhatsApp. */}
            {soEmail &&
              (semEmail ? (
                <>
                  <p className="wz-note">
                    Você indicou que <b>não tem e-mail</b>. Sua inscrição será enviada sem o código
                    de verificação e <b>conferida pelo sindicato</b> antes de ser confirmada.
                  </p>
                  <button type="button" className="wz-alt-acao wz-btn-ghost" onClick={voltarAoEmail}>
                    Tenho e-mail — quero informar
                  </button>
                </>
              ) : (
                <button type="button" className="wz-alt-acao wz-btn-ghost" onClick={marcarSemEmail}>
                  Não tenho e-mail
                </button>
              ))}

            {pedeCampo('cidade') && (
              <TextField
                label="Cidade"
                value={form.cidade}
                onChange={(v) => set('cidade', v)}
                placeholder="Sua cidade"
                error={errors.cidade}
              />
            )}
          </div>
        )}

        {step === S.CRIANCAS && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Crianças</h3>
            <CriancasEditor
              criancas={form.criancas}
              errors={errors}
              onAlterar={setCrianca}
              onAdicionar={adicionarCrianca}
              onRemover={removerCrianca}
            />
          </div>
        )}

        {step === S.SINDICAL && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Contribuinte</h3>
            <ChoiceField
              label="Você quer se sindicalizar?"
              options={['Sim', 'Não']}
              value={form.querSindicalizar}
              onChange={(v) => set('querSindicalizar', v as InscricaoForm['querSindicalizar'])}
              error={errors.querSindicalizar}
            />
          </div>
        )}

        {step === S.EMPRESA && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Empresa onde trabalha</h3>
            {completando === 'cnpj' && (
              <p className="wz-note">
                Encontramos sua inscrição
                {pendProtocolo && <> (protocolo <b>{pendProtocolo}</b>)</>} pendente de
                CNPJ. Informe o CNPJ para concluir.
              </p>
            )}
            <ChoiceField
              label="Você tem o CNPJ da empresa?"
              options={['Sim', 'Não']}
              value={form.temCnpj}
              onChange={(v) => set('temCnpj', v as InscricaoForm['temCnpj'])}
              error={errors.temCnpj}
            />
            {form.temCnpj === 'Sim' && (
              <>
                <TextField
                  label="CNPJ"
                  value={form.cnpj}
                  onChange={(v) => set('cnpj', maskCNPJ(v))}
                  placeholder="00.000.000/0000-00"
                  inputMode="numeric"
                  error={errors.cnpj}
                />
                <TextField
                  label="Nome da empresa"
                  value={form.empresaNome}
                  onChange={(v) => set('empresaNome', v)}
                  placeholder="Razão social ou nome fantasia"
                  error={errors.empresaNome}
                />
              </>
            )}
            {form.temCnpj === 'Não' && (
              <p className="wz-note">
                Sem o CNPJ, sua inscrição ficará com <b>pendência de CNPJ</b>. Você poderá completar
                depois.
              </p>
            )}
          </div>
        )}

        {step === S.HOLERITE && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Holerite</h3>
            {completando === 'holerite' && (
              <p className="wz-note">
                Sua inscrição
                {pendProtocolo && <> (protocolo <b>{pendProtocolo}</b>)</>} está pendente do
                holerite. Envie o documento para concluir.
              </p>
            )}
            {avisoHolerite && !form.holeriteArquivo && (
              <p className="wz-note">
                O arquivo que você tinha anexado <b>não sobreviveu ao recarregamento</b> da página.
                Seus outros dados foram preservados — anexe o holerite novamente para concluir.
              </p>
            )}
            <ChoiceField
              label="Você possui o holerite agora?"
              options={['Sim', 'Não']}
              value={form.possuiHolerite}
              onChange={(v) => set('possuiHolerite', v as InscricaoForm['possuiHolerite'])}
              error={errors.possuiHolerite}
            />
            {form.possuiHolerite === 'Sim' && (
              <>
                <FileField
                  label="Arquivo do holerite"
                  fileName={form.holeriteNome}
                  onPick={escolherHolerite}
                  error={errors.holerite}
                  hint="PDF, JPG, PNG ou HEIC (foto/print). Máx. 10 MB."
                />
                {!form.holeriteArquivo && !errors.holerite && (
                  <p className="wz-note">
                    Se enviar sem anexar o arquivo, sua inscrição ficará como <b>pendente de
                    holerite</b> — você poderá enviá-lo depois.
                  </p>
                )}
              </>
            )}
            {form.possuiHolerite === 'Não' && (
              <p className="wz-note">
                Sem o holerite agora, sua inscrição ficará como <b>pendente de holerite</b>. Você
                poderá enviá-lo depois.
              </p>
            )}
          </div>
        )}

        {step === S.ESCOLHA && opcaoEvento && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">{opcaoEvento.label}</h3>
            <p className="wz-note">
              Você pode escolher uma. A escolha é definitiva.
            </p>
            <ChoiceField
              label={opcaoEvento.label}
              options={opcaoEvento.itens}
              value={form.opcaoEscolhida}
              onChange={(v) => set('opcaoEscolhida', v)}
              error={errors.opcaoEscolhida}
              empilhado
              rotuloOculto
            />
          </div>
        )}

        {step === S.REVISAO && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Revisão</h3>
            {completando ? (
              // Completar pendência: só o CPF (identificação) + o que foi
              // preenchido agora. O restante já está na inscrição original.
              <>
                <p className="wz-note">
                  Concluindo sua inscrição
                  {pendProtocolo && <> (protocolo <b>{pendProtocolo}</b>)</>}. Os demais dados
                  da inscrição original serão mantidos.
                </p>
                <ul className="wz-review">
                  <Item k="CPF" v={form.cpf} />
                  {completando === 'cnpj' && <Item k="CNPJ" v={form.cnpj} />}
                  {completando === 'cnpj' && <Item k="Empresa" v={form.empresaNome} />}
                  {(completando === 'cnpj' || completando === 'holerite') && (
                    <Item
                      k="Holerite"
                      v={form.holeriteNome || 'Não anexado (ficará pendente)'}
                    />
                  )}
                </ul>
              </>
            ) : (
              <ul className="wz-review">
                <Item k="CPF" v={form.cpf} />
                <Item k="Nome" v={pedeCampo('nome_completo') ? form.nomeCompleto : nomeAfsys} />
                <Item k="WhatsApp" v={form.whatsapp} />
                <Item k="E-mail" v={semEmail ? 'Não tenho e-mail' : form.email} />
                {/* Com um único canal habilitado não houve preferência a exibir. */}
                {escolheCanal && (
                  <Item
                    k="Prefere receber por"
                    v={form.contatoPreferido === 'email' ? 'E-mail' : 'WhatsApp'}
                  />
                )}
                {pedeCampo('cidade') && <Item k="Cidade" v={form.cidade} />}
                {pedeCriancas &&
                  form.criancas.map((c, i) => (
                    <Item
                      key={i}
                      k={`Criança ${i + 1}`}
                      v={[c.nome, c.vinculo, c.faixaEtaria].filter(Boolean).join(' · ')}
                    />
                  ))}
                {/* Pergunta não feita a quem já é sindicalizado, nem quando o
                    evento não pede o campo. */}
                {!sindicalizado && pedeCampo('quer_sindicalizar') && (
                  <Item k="Quer se sindicalizar" v={form.querSindicalizar} />
                )}
                {pedeCampo('possui_cnpj') && <Item k="Tem CNPJ" v={form.temCnpj} />}
                {pedeCampo('possui_cnpj') && form.temCnpj === 'Sim' && (
                  <Item k="CNPJ" v={form.cnpj} />
                )}
                {pedeCampo('possui_cnpj') && form.temCnpj === 'Sim' && (
                  <Item k="Empresa" v={form.empresaNome} />
                )}
                {/* Etapa não percorrida (sem CNPJ, empresa isenta ou campo
                    desativado no evento) não vira linha. */}
                {!semCnpj && !isentoHolerite && pedeCampo('possui_holerite') && (
                  <Item k="Possui holerite" v={form.possuiHolerite} />
                )}
                {form.possuiHolerite === 'Sim' && (
                  <Item k="Holerite" v={form.holeriteNome || 'Não anexado (ficará pendente)'} />
                )}
                {opcaoEvento && form.opcaoEscolhida && (
                  <Item k={opcaoEvento.label} v={form.opcaoEscolhida} />
                )}
              </ul>
            )}

            <p className="wz-note">
              {!otpObrigatorio
                ? 'Confira os dados acima. Ao concluir, seu comprovante aparece na tela — guarde o protocolo.'
                : semEmail
                ? 'Sem e-mail não há como enviar o código. No próximo passo você conclui a inscrição, e o sindicato confere seus dados antes de confirmar.'
                : 'No próximo passo enviamos um código para confirmar sua inscrição.'}
            </p>

            {/* Sem etapa de Verificação, é aqui que o submit acontece: o
                desafio do Turnstile precisa estar nesta tela. */}
            {!otpObrigatorio && (
              <>
                <Turnstile
                  onVerify={setRevToken}
                  onExpire={() => setRevToken('')}
                  resetKey={revResetKey}
                />
                {erroSubmit && <p className="wz-erro">{erroSubmit}</p>}
              </>
            )}
          </div>
        )}

        {step === S.OTP && (
          <div className="wz-step-body">
            <h3 className="wz-step-title">Verificação</h3>
            {semEmail ? (
              <p className="wz-lgpd">
                Sem e-mail não há como enviar o código de verificação. Podemos concluir sua
                inscrição assim mesmo: ela será <b>conferida pelo sindicato</b> antes de ser
                confirmada.
              </p>
            ) : (
              <p className="wz-lgpd">
                Para concluir, enviamos um código de {OTP_TAMANHO} dígitos. Confira{' '}
                {escolheCanal ? 'o canal e o contato' : 'o contato'} — se estiver errado, corrija
                aqui.
              </p>
            )}

            {/* O sistema do celular costuma descartar a aba em segundo plano; o
                rascunho na sessão é o que devolve tudo ao voltar. Só prometemos
                isso quando a gravação está mesmo funcionando. */}
            {rascunhoAtivo && !semEmail && (
              <span className="wz-hint wz-guardado">
                Ao buscar o código {prefereEmail ? 'no seu e-mail' : 'no seu WhatsApp'}, volte para
                esta aba. Seus dados ficam salvos.
              </span>
            )}

            {/* Só os canais habilitados no evento. Com um só, nada a escolher. */}
            {!semEmail &&
              (escolheCanal ? (
                <ChoiceField
                  label="Onde receber o código"
                  options={['WhatsApp', 'E-mail']}
                  value={prefereEmail ? 'E-mail' : 'WhatsApp'}
                  onChange={(v) => trocarCanalOtp(v === 'E-mail' ? 'email' : 'whatsapp')}
                />
              ) : (
                <p className="wz-note">
                  {prefereEmail
                    ? 'O código será enviado para o seu e-mail.'
                    : 'O código será enviado pelo seu WhatsApp.'}
                </p>
              ))}

            {semEmail ? null : prefereEmail ? (
              <TextField
                key="otp-email"
                label="E-mail"
                value={form.email}
                onChange={(v) => {
                  set('email', v);
                  setOtpErro('');
                }}
                placeholder="voce@exemplo.com"
                inputMode="email"
              />
            ) : (
              <TextField
                key="otp-whatsapp"
                label="WhatsApp / Celular"
                value={form.whatsapp}
                onChange={(v) => {
                  set('whatsapp', maskPhone(v));
                  setOtpErro('');
                }}
                placeholder="(00) 00000-0000"
                inputMode="tel"
              />
            )}

            {!semEmail && otpFase === 'codigo' && (
              <TextField
                label="Código recebido"
                value={otpCodigo}
                onChange={(v) => {
                  setOtpCodigo(onlyDigits(v).slice(0, OTP_TAMANHO));
                  setOtpErro('');
                }}
                placeholder="000000"
                inputMode="numeric"
              />
            )}

            <div className="wz-verify">
              <span className="wz-label">Verificação de segurança</span>
              <Turnstile
                resetKey={otpResetKey}
                onVerify={(t) => setOtpToken(t)}
                onExpire={() => setOtpToken('')}
              />
            </div>

            {otpAviso && <p className="wz-note">{otpAviso}</p>}
            {otpErro && <p className="wz-err wz-err-block">{otpErro}</p>}
            {erroSubmit && <p className="wz-err wz-err-block">{erroSubmit}</p>}

            <div className="wz-nav">
              <button className="wz-btn-ghost" onClick={voltar} disabled={busy}>
                ← Voltar
              </button>

              {semEmail ? (
                // Sem código: o submit vai com EMAIL vazio e o backend grava a
                // inscrição pendente de validação pelo sindicato.
                <button
                  className="wz-btn"
                  onClick={() => enviar(otpToken)}
                  disabled={busy || !otpToken}
                >
                  {busy ? 'Concluindo…' : 'Concluir sem código'}
                </button>
              ) : otpValidado ? (
                <button
                  className="wz-btn"
                  onClick={() => enviar(otpToken)}
                  disabled={busy || !otpToken}
                >
                  {busy ? 'Concluindo…' : 'Concluir inscrição'}
                </button>
              ) : otpFase === 'envio' ? (
                <button
                  className="wz-btn"
                  onClick={() => pedirCodigo(false)}
                  disabled={busy || !otpToken}
                >
                  {busy ? 'Enviando…' : 'Enviar código'}
                </button>
              ) : (
                <button
                  className="wz-btn"
                  onClick={validarEConcluir}
                  disabled={busy || !otpToken || otpCodigo.length !== OTP_TAMANHO}
                >
                  {busy ? 'Confirmando…' : 'Validar e concluir'}
                </button>
              )}
            </div>

            {!semEmail && otpFase === 'codigo' && !otpValidado && (
              <button
                className="wz-btn-ghost wz-reenviar"
                onClick={() => pedirCodigo(true)}
                disabled={busy || otpEspera > 0 || !otpToken}
              >
                {otpEspera > 0 ? `Reenviar código em ${otpEspera}s` : 'Não recebi — reenviar código'}
              </button>
            )}

            {/* Saída de quem não tem e-mail: só quando o e-mail é o ÚNICO canal
                habilitado, e enquanto o código não foi validado. */}
            {soEmail && !otpValidado && (
              <button
                type="button"
                className="wz-btn-ghost wz-alt-acao"
                onClick={semEmail ? voltarAoEmail : marcarSemEmail}
                disabled={busy}
              >
                {semEmail ? 'Tenho e-mail — quero receber o código' : 'Não tenho e-mail'}
              </button>
            )}
          </div>
        )}

        {/* navegação (LGPD e Verificação têm seus próprios botões) */}
        {step !== S.LGPD && step !== S.OTP && (
          <div className="wz-nav">
            {step > S.CPF ? (
              <button className="wz-btn-ghost" onClick={voltar} disabled={busy}>
                ← Voltar
              </button>
            ) : (
              <span />
            )}
            <button
              className="wz-btn"
              onClick={avancar}
              disabled={
                busy ||
                (step === S.CPF && !cpfToken && !cpfJaChecado) ||
                (step === S.REVISAO && !otpObrigatorio && !revToken)
              }
            >
              {busy ? 'Aguarde…' : (
                <>
                  {step === S.REVISAO
                    ? otpObrigatorio
                      ? 'Ir para a verificação'
                      : 'Concluir inscrição'
                    : 'Avançar'}{' '}
                  <span className="arr">→</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </Shell>
  );
}

// Casca comum: header (nav) → card de duas colunas. A coluna azul (esquerda no
// desktop / faixa de topo no mobile) traz voltar + "Inscrição" + o `aside`
// (lista de etapas + info do evento); a coluna branca traz o conteúdo da etapa.
function Shell({
  children,
  evento,
  aside,
}: {
  children: ReactNode;
  evento: Evento;
  aside?: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="pg">
      <Nav />
      <div className="wz-main">
        <div className="wz-shell">
          <aside className="wz-side">
            <button className="wz-back" onClick={() => navigate(`/evento/${evento.slug}`)}>
              ← {evento.titulo}
            </button>
            <h1 className="wz-title">Inscrição</h1>
            {aside}
          </aside>
          <div className="wz-content">{children}</div>
        </div>
      </div>
    </div>
  );
}

// Período de inscrições para a coluna azul do wizard, com ano nos dois lados
// (ex.: "01/06 — 31/07" -> "01/06/2026 — 31/07/2026"). O ano é extraído de
// outra meta do evento (ex.: Prova "13 set 2026"); sem ano, usa o valor cru.
function periodoInscricoes(evento: Evento): string | null {
  const insc = evento.metas.find((m) => /inscri/i.test(m.k));
  if (!insc) return null;
  // Já vem com ano no próprio texto (ex.: "04/09/2026 — 25/09/2026"): usa como está.
  if (/\d{2}\/\d{2}\/\d{4}/.test(insc.v)) return insc.v;
  const ano = evento.metas.map((m) => m.v).join(' ').match(/\b(20\d{2})\b/)?.[1];
  if (!ano) return insc.v;
  // acrescenta /ano a cada "dd/mm" que ainda não tenha ano
  return insc.v.replace(/(\d{2}\/\d{2})(?!\/)/g, `$1/${ano}`);
}

function Item({ k, v }: { k: string; v: string }) {
  return (
    <li>
      <span className="rk">{k}</span>
      <span className="rv">{v || '—'}</span>
    </li>
  );
}
