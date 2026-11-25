# Mnemo

API de repetição espaçada em Rust, com Axum, PostgreSQL, SQLx e FSRS-7,
acompanhada de uma interface web local.
O primeiro fluxo permite cadastrar conteúdo, vincular alunos, consultar a fila,
simular intervalos e registrar revisões de forma transacional.

## Desenvolvimento com mise

Pré-requisitos: [mise](https://mise.jdx.dev/), compilador C e Podman para o banco local.
A versão do Rust e as tarefas estão em `mise.toml`; as dependências estão fixadas
em `Cargo.lock`.

```sh
mise trust
mise install
cp .env.example .env
```

Preencha `MNEMO_API_KEY` em `.env` com uma chave própria de pelo menos 32 caracteres
ASCII, sem espaços. Por exemplo, gere uma chave com `openssl rand -hex 32`.
O mise carrega `.env` automaticamente. Esse arquivo fica fora do controle de versão.

```sh
mise run db:up
mise run dev
```

Abra **http://127.0.0.1:3000** para usar a interface. Ela inclui resumo com
contagens reais, cadastro de frases, perfis de estudo, modo foco e avaliação com
os intervalos calculados pelo FSRS. Em um perfil vazio, você pode adicionar suas
frases ou escolher carregar seis exemplos em inglês. Os exemplos são opcionais
e não são inseridos automaticamente.

Na revisão, **Ouvir** esconde o texto até a resposta ser revelada; **Ler** mostra
a frase original. O áudio usa a síntese de voz do navegador, no idioma cadastrado
na frase. A disponibilidade e a qualidade dependem das vozes instaladas; se o
áudio falhar, a interface permite continuar no modo leitura.

Atalhos: `R` reproduz a frase; `Espaço` revela a resposta e depois avalia como
"Bom"; `1` a `4` escolhem a avaliação. `Esc` sai do foco e depois retorna ao
resumo. As revisões são persistidas imediatamente. A fila de uma sessão contém
até 100 inscrições vencidas; se houver mais, inicie outra sessão ao terminar.

O perfil inicial é `pessoal`. O seletor no cabeçalho permite usar o identificador
de outro aluno, inclusive um já utilizado pela API. A escolha fica no navegador;
o conteúdo e o progresso ficam no PostgreSQL. Perfis não são contas com senha.
Os contadores de palavras consideram as palavras distintas do campo `question`,
sem distinguir maiúsculas/minúsculas. A lista do resumo se atualiza a cada 30
segundos enquanto estiver visível.

A interface é servida pelo Rust com HTML, CSS e JavaScript incorporados ao
binário, sem etapa de build de frontend. Alterações em `web/` exigem recompilar
ou reiniciar `mise run dev`. As rotas locais `/web-api` usam a mesma camada de
aplicação da API e **não expõem `MNEMO_API_KEY` ao navegador**. Elas aceitam apenas
conexões de loopback com host local e cabeçalho específico, rejeitando origens
externas. Esta interface destina-se ao uso neste computador; acesso remoto
autenticado precisará de uma implementação própria antes de ser habilitado.

O banco usa a porta local `54329`, um volume persistente chamado
`mnemo-postgres-data` e credenciais apenas para desenvolvimento. A API escuta em
`127.0.0.1:3000` por padrão e executa as migrações ao iniciar. Se o banco ainda
estiver inicializando, aguarde `podman healthcheck run mnemo-postgres` passar.
Para usar outro PostgreSQL ou Docker, basta ajustar `DATABASE_URL`; o serviço
não depende de Podman em execução.

```sh
mise run check             # rustfmt e clippy, incluindo os testes
mise run test              # testes unitários e HTTP sem banco
mise run test:integration  # testes de API com PostgreSQL real
mise run db:stop
```

Os testes de integração usam `TEST_DATABASE_URL`, criam bancos isolados e os
removem após a execução. O usuário de teste precisa de permissão `CREATEDB`.
Eles são explicitamente ignorados em um `cargo test` comum; use a tarefa acima.

## Contrato HTTP

Todos os endpoints `/v1` exigem `Authorization: Bearer <MNEMO_API_KEY>`.
Esta versão destina-se à integração entre servidores: a chave tem acesso a todos
os alunos da instalação. A aplicação consumidora autentica seus usuários e decide
quais alunos cada usuário pode acessar. Não coloque essa chave em código de navegador.
Isolamento entre aplicações com credenciais próprias ainda não está implementado.

`learner_id` é um identificador externo de 1 a 200 caracteres, como `alice` ou um
UUID da aplicação consumidora. Não é necessário cadastrar um aluno separadamente.
`item_id` e `enrollment_id` são UUIDs gerados pelo Mnemo.

| Método | Caminho | Função |
| --- | --- | --- |
| POST | `/v1/items` | Cria um item com conteúdo JSON e referência externa opcional |
| GET | `/v1/items/{id}` | Consulta o item |
| POST | `/v1/learners/{learner_id}/enrollments` | Vincula um aluno a um item |
| GET | `/v1/enrollments/{id}` | Consulta progresso e versão atual |
| GET | `/v1/learners/{learner_id}/queue?limit=50` | Busca o próximo lote vencido |
| POST | `/v1/enrollments/{id}/preview` | Calcula as quatro alternativas sem gravar |
| POST | `/v1/enrollments/{id}/reviews` | Registra resposta e atualiza progresso |
| GET | `/v1/enrollments/{id}/reviews?after_version=0&limit=50` | Consulta histórico paginado |
| GET | `/v1/learners/{learner_id}/study-policy` | Consulta política efetiva |
| PUT | `/v1/learners/{learner_id}/study-policy` | Substitui as configurações e incrementa sua versão |
| GET | `/openapi.json` | Especificação OpenAPI pública, gerada dos tipos e rotas |
| GET | `/health` | Verifica se o processo atende HTTP |
| GET | `/ready` | Verifica acesso ao banco |

Os limites de consulta vão de 1 a 100, com padrão 50. A fila contém inscrições
vencidas em ordem de vencimento e UUID, incluindo itens novos. `has_more` indica
se existem mais itens: processe o lote e consulte a fila novamente. A consulta
não reserva itens entre dispositivos; a versão protege a gravação concorrente.
No histórico, use `next_after_version` como cursor até ele retornar `null`.

O corpo máximo é 256 KiB. Campos desconhecidos nos objetos de entrada são
rejeitados; `content` aceita propriedades arbitrárias e deve ser um objeto JSON.
Erros têm formato `{"error":{"code":"...","message":"..."}}`.
Cada resposta inclui `x-request-id`.

## Exemplo de integração

Os exemplos usam variáveis de shell. Execute pelo ambiente do mise ou exporte sua
chave antes. Substitua os IDs pelos retornados nas respostas anteriores.

```sh
curl -sS http://127.0.0.1:3000/v1/items \
  -H "Authorization: Bearer $MNEMO_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"external_id":"geografia:brasil","content":{"question":"Capital do Brasil?","answer":"Brasília"}}'

curl -sS http://127.0.0.1:3000/v1/learners/alice/enrollments \
  -H "Authorization: Bearer $MNEMO_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"item_id":"<UUID DO ITEM>"}'

curl -sS http://127.0.0.1:3000/v1/learners/alice/queue \
  -H "Authorization: Bearer $MNEMO_API_KEY"

ENROLLMENT_ID='<UUID DA INSCRICAO>'

curl -sS -X POST "http://127.0.0.1:3000/v1/enrollments/$ENROLLMENT_ID/preview" \
  -H "Authorization: Bearer $MNEMO_API_KEY"

curl -sS "http://127.0.0.1:3000/v1/enrollments/$ENROLLMENT_ID/reviews" \
  -H "Authorization: Bearer $MNEMO_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: review-unique-001' \
  -d '{"rating":"good","expected_version":0}'
```

`rating` aceita `again` (não lembrou), `hard` (lembrou com dificuldade), `good`
(lembrou) ou `easy` (lembrou facilmente). `hard` indica uma lembrança bem-sucedida.
Não envie `hard` quando a resposta foi esquecida.

Revisões retornam HTTP 200, inclusive em uma repetição idempotente. Reenvie
exatamente o mesmo corpo e chave se uma resposta se perder: o Mnemo devolve o
resultado original sem contabilizar outra revisão. As chaves são únicas na
instalação, não expiram nesta versão e não podem ser reutilizadas para outro
corpo ou inscrição. Uma versão desatualizada ou chave reutilizada indevidamente
retorna 409. Nesse caso, consulte o estado atual antes de tomar uma nova decisão.

O cliente envia apenas a versão da inscrição. Mudanças de política são aplicadas
pela versão vigente quando a revisão é registrada, portanto um preview não
garante os mesmos intervalos posteriormente. Uma alteração de política não
reagenda itens já gravados; ela vale para as próximas revisões.

## Motor e políticas

O motor é `fsrs-rs` **7.0.0**, fixado no manifesto. Ele usa o modelo FSRS-7 com
parâmetros padrão, incluindo o estado `stability_fast`. Uma revisão salva o motor,
a política completa, a versão da política e os estados anterior e resultante.
Atualizações do algoritmo devem ser tratadas como migrações explícitas.

Padrões da política de estudo:

```json
{
  "desired_retention": 0.9,
  "maximum_interval_days": 36500,
  "again_delay_seconds": 60
}
```

A retenção permitida vai de 0.7 a 0.99. O intervalo máximo vai de 1 a 36500 dias.
O atraso após falha vai de 60 a 86400 segundos. Uma política ainda não customizada
tem versão zero; a primeira gravação cria a versão um.

O FSRS recebe o tempo decorrido em dias fracionários, preservando revisões no
mesmo dia. O agendamento usa segundos: `again` volta após o atraso configurado;
as outras avaliações usam o intervalo calculado, limitado ao máximo e com mínimo
de 60 segundos. Essa política simples ainda não reproduz todos os passos de
aprendizagem do Anki. Todos os horários são atribuídos pelo servidor e armazenados
em UTC. Um dia significa 24 horas; ainda não há calendário de estudo por fuso.

## Organização e limites da primeira versão

- `src/api.rs`: transporte HTTP, validação de entrada e documentação dos endpoints.
- `src/application.rs`: transação de revisão, idempotência e concorrência.
- `src/domain.rs`: contrato `Scheduler`, adaptador FSRS e política de agendamento.
- `src/infrastructure.rs`: consultas de estado e política no PostgreSQL.
- `src/web.rs`: interface local e endpoints para o navegador.
- `web/`: HTML, CSS e JavaScript da interface, sem dependências externas.
- `migrations/`: esquema e índices.
- `tests/api.rs`: testes com banco real, incluindo concorrência.

Cada aluno possui um estado independente para cada item. Uma restrição impede
duas inscrições do mesmo aluno para o mesmo item. O conteúdo pode ficar no Mnemo
ou em outro sistema, referenciado por `external_id` e pelas propriedades de
`content`.

A revisão bloqueia a inscrição com `SELECT ... FOR UPDATE`, verifica a versão e
grava progresso e evento na mesma transação. O histórico é append-only pela API;
não existem endpoints para alterar ou remover revisões. O usuário do banco ainda
tem acesso administrativo aos dados.

Ficam para versões posteriores: limites diários e priorização de novos itens,
suspensão, decks, desfazer revisão, sincronização offline, parâmetros treinados
por aluno, importação do Anki e autenticação multiaplicação. A API atual permite
revisões antecipadas.

Dependência do motor: [fsrs-rs](https://github.com/open-spaced-repetition/fsrs-rs),
licenciada sob BSD-3-Clause. A licença do próprio Mnemo ainda precisa ser escolhida.
