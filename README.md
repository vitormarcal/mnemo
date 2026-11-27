# Mnemo

Interface local e API em Rust para o **backend oficial do Anki**. O pacote
`anki==26.9.4` expõe o núcleo Rust do Anki através de um processo Python interno,
sem interface gráfica e sem depender do Anki Desktop aberto.

```text
Interface HTML/CSS/JS e clientes HTTP
                 ↓
         API Rust / Axum
                 ↓ JSON-lines privado
  Adaptador Python + pacote oficial anki
                 ↓
      Backend Rust oficial do Anki
                 ↓
 Coleções SQLite, revlog e mídia nativos
```

O Anki calcula a fila, a elegibilidade dos cartões, os estados de cada botão,
aprendizagem, reaprendizagem, calendário e histórico. O Mnemo não implementa
fórmulas ou seleção próprias de repetição espaçada.

O modo inicial é **Anki clássico**, com padrões nativos: aprendizagem em 1/10
minutos, graduação nominal em 1 dia e Fácil nominal em 4 dias. Fuzz, antecipação,
limites diários e virada de dia pertencem ao backend. O intervalo real de Fácil
pode variar, por exemplo, entre 3 e 5 dias. Os rótulos da interface vêm do Anki.

## Executar com mise

Requer mise e ferramentas de compilação de Rust. A configuração atual é voltada
a Linux/macOS. Rust, Python, uv e Node têm versões fixadas em `mise.toml`.
Node é usado somente pelas ferramentas de desenvolvimento e testes de navegador.

```sh
mise trust
mise install
cp .env.example .env
```

Preencha `MNEMO_API_KEY` com pelo menos 32 caracteres sem espaços; por exemplo,
gere uma chave com `openssl rand -hex 32`. O mise carrega `.env`, ignorado pelo
Git. Não é necessário PostgreSQL nem container de banco.

```sh
mise run dev
```

Abra **http://127.0.0.1:3000**. A tarefa executa `uv sync --frozen`, compila Rust
e inicia o worker. Python e suas dependências ficam em `.venv/`.

```sh
mise run fmt
mise run check
mise run test
mise run test:integration
mise run browser:install # Uma vez: instala Chromium para os testes
mise run test:browser
```

Os testes usam o pacote oficial, coleções temporárias e mídia temporária; não
modificam `data/`. `uv.lock`, `Cargo.lock` e `package-lock.json` fixam as dependências.
Os testes Playwright iniciam seu próprio servidor, com coleções temporárias e
porta 3211 (configurável com `MNEMO_TEST_PORT`); não reutilizam o servidor de uso
pessoal. Falhas salvam screenshots e traces em `test-results/`.
Os testes de processo interrompem o worker real antes/depois do commit e
exercitam timeout e desconexão HTTP. As barreiras são exclusivas dos fixtures
em `tests/fixtures/`, sem operações de teste expostas na API.

## Docker

O `Dockerfile` tem dois alvos: `runtime` (padrão, binário release sem compiladores)
e `development` (binário debug, fontes e ferramentas Rust/Python). Ambos usam
Python/uv/Rust nas versões do mise e executam o serviço como usuário `mnemo`,
UID 10001. `.env`, dados locais e caches do host não entram no contexto de build.
A imagem tem healthcheck em `/ready`, consultando o backend Anki real.

### Desenvolvimento com Compose

Requer Docker com BuildKit e Compose com suporte a Watch e `sync+restart`.
O arquivo é `compose.dev.yaml`. Use a chave já configurada no `.env`:

```sh
mise run docker:dev
# Equivalente:
docker compose -f compose.dev.yaml up --build --watch
```

Abra **http://127.0.0.1:3000**. Se o servidor nativo já estiver nessa porta,
pare-o ou configure `MNEMO_HTTP_PORT=3001` no `.env` e abra a porta 3001.
A porta do container continua sendo 3000. O fuso padrão do Compose é
`America/Sao_Paulo`, configurável com `TZ` no `.env`, para a virada de dia do Anki.

Rust, interface incorporada e manifests de dependências acionam rebuild com
cache de compilação; Python é sincronizado e o serviço reinicia. Após a recarga,
atualize a aba do navegador. O modo Watch segue a
[documentação do Compose](https://docs.docker.com/compose/how-tos/file-watch/).

O volume `mnemo-dev_data` guarda as coleções e mídia, separado de `./data/`.
Os volumes de Cargo aceleram testes executados dentro do container. Para executar
os testes Rust/Python nesse ambiente:

```sh
docker compose -f compose.dev.yaml exec mnemo cargo test --locked
docker compose -f compose.dev.yaml exec mnemo python -m unittest discover -s backend -p 'test_*.py' -v
mise run docker:logs
mise run docker:down
```

`down` preserva os volumes. `down --volumes` apaga os dados de desenvolvimento.
Mudanças nas variáveis do `.env` precisam de um novo `up` para recriar o container.

Dentro de Docker, conexões publicadas passam pela ponte de rede e não chegam
como loopback. O Compose define `MNEMO_WEB_ALLOW_NON_LOOPBACK=true` e publica a
porta **apenas em 127.0.0.1**. As verificações de Host local, Origin, Fetch Metadata
e `X-Mnemo-Client` continuam ativas. Fora desse modo, conexões web não loopback
continuam rejeitadas. A API `/v1` sempre exige a chave Bearer.

### Imagem final

```sh
mise run docker:build
mise exec -- docker run --rm --init \
  --env MNEMO_API_KEY \
  --env MNEMO_WEB_ALLOW_NON_LOOPBACK=true \
  --env TZ=America/Sao_Paulo \
  --publish 127.0.0.1:3000:3000 \
  --mount type=volume,source=mnemo-data,target=/data \
  mnemo:local
```

O mise fornece a chave do `.env` ao comando; apenas `MNEMO_API_KEY` é repassada.
Os caminhos dentro da imagem são `/app/backend`, `/app/.venv/bin/python` e `/data`.
Não monte o diretório de dados em dois processos simultâneos.

## Dados

Cada perfil tem uma coleção independente, fora da pasta do Anki Desktop:

```text
data/
  .lock
  <sha256 do identificador do aluno>/
    collection.anki2
    collection.media/
    collection.media.db2
    mnemo.sqlite3
    profile.json
```

O Anki gerencia coleção e mídia. `mnemo.sqlite3` guarda apenas tokens de preview
e idempotência de transporte. Não há outra cópia do agendamento. O hash evita
interpretar identificadores de alunos como caminhos.

O worker acessa as coleções sequencialmente no mesmo thread, mantendo até oito
abertas. Um lock impede dois processos Mnemo de usar o mesmo diretório. Para
abrir uma coleção no Anki Desktop, pare o Mnemo antes. Para backup, pare o
serviço e copie `data/` inteiro, incluindo mídia e metadados de idempotência.

O perfil inicial é `pessoal`. Perfis separam dados e não são contas com senha.
Os baralhos ficam sob uma raiz `Mnemo`, oculta na interface, para permitir estudar
todos juntos. Existe um baralho inicial `Geral`; todo cartão pertence a um
baralho Anki. Não é implementada sincronização com AnkiWeb.

IDs da API são IDs nativos Anki representados como **strings**, sempre usados
no contexto do aluno, preservando precisão em JavaScript.

## API

Todos os endpoints `/v1` exigem `Authorization: Bearer <MNEMO_API_KEY>`.
A chave acessa a instalação inteira e deve ficar no servidor consumidor.
A interface usa `/web-api`, restrita por padrão a loopback, host local e mesma
origem. O modo Docker descrito acima permite a conexão pela ponte de rede.
A chave nunca é enviada ao navegador.

- `/openapi.json`: contrato gerado dos tipos e handlers.
- `/health`: disponibilidade do processo HTTP.
- `/ready`: consulta ao backend Anki real.
- Erros: `{"error":{"code":"...","message":"..."}}`.
- Toda resposta inclui `x-request-id`.

| Método | Caminho após `/v1` | Função |
| --- | --- | --- |
| GET | `/engine` | Versão Anki efetivamente carregada |
| GET | `/learners/{learner}/dashboard` | Estatísticas, contagens nativas e baralhos |
| GET / POST | `/learners/{learner}/decks` | Listar / criar baralhos |
| GET / POST | `/learners/{learner}/phrases` | Listar página / criar nota e cartão Anki |
| POST | `/learners/{learner}/phrases/check` | Verificar o primeiro campo sem cadastrar |
| POST | `/learners/{learner}/phrases/upload` | Criar frase com áudio via multipart |
| GET | `/learners/{learner}/queue` | Fila e contagens do Anki |
| POST | `/learners/{learner}/examples` | Cadastrar as frases de exemplo |
| GET | `/learners/{learner}/cards/{id}` | Estado e versão do cartão |
| POST | `/learners/{learner}/cards/{id}/preview` | Previsão nativa e token |
| POST / GET | `/learners/{learner}/cards/{id}/reviews` | Responder / consultar revlog |
| PATCH | `/learners/{learner}/cards/{id}/deck` | Mover cartão preservando progresso |
| GET | `/learners/{learner}/notes/{id}` | Texto e referência de áudio |
| GET | `/learners/{learner}/notes/{id}/audio` | Baixar mídia com autenticação |

Dashboard, fila e preview aceitam `?deck_id=ID`. Sem filtro, usam a raiz. A fila
aceita `limit` entre 1 e 100, padrão 100. A seleção respeita limites diários
nativos: nem todas as frases da coleção precisam estar elegíveis no dia.
A interface consulta novamente a fila depois de cada resposta e mostra os totais
nativos de `counts`, que podem ser maiores que o lote de `items`.

O dashboard retorna apenas estatísticas e baralhos, sem `items`. A biblioteca
usa `GET /phrases?limit=50&deck_id=ID`, com `items` e `next_cursor` na resposta.
Para continuar, envie `before=<next_cursor>`; o limite máximo é 100. A ordem é
por ID de cartão decrescente. Inserções novas não deslocam as páginas em curso;
mover cartões entre baralhos pode mudar a composição das páginas seguintes.
A atualização automática de 30 segundos consulta somente as estatísticas.

Duplicidade, IDs externos e palavras usam índices descartáveis em memória,
reconstruídos das notas Anki quando necessários. Criações atualizam o índice;
mudanças de baralho invalidam as estatísticas. Ao reabrir uma coleção, inclusive
após edição offline no Anki Desktop, os índices são reconstruídos.

### Criar e responder

Criação: envie `question`, `answer`, e opcionalmente `deck_id` e `external_id`.
A interface consulta a duplicidade enquanto você digita o primeiro campo,
após 350 ms sem alterações, e destaca o campo quando encontra uma frase igual.
Para fazer a mesma consulta pela API, envie apenas `{"question":"..."}` a
`phrases/check`: o resultado contém `exists` e, havendo repetição, os IDs da nota,
do cartão e o nome do baralho. A consulta não cadastra nem reserva uma frase;
a criação mantém a validação final para proteger requisições concorrentes.
Frases repetidas no mesmo perfil, inclusive em baralhos diferentes, são
rejeitadas com HTTP 409 e código `duplicate_phrase`. A comparação desconsidera
maiúsculas/minúsculas, espaços extras e diferenças de composição Unicode;
preserva pontuação e acentos. A verificação ocorre antes de gravar nota ou áudio.
A resposta contém `note` e `card`. Obtenha o preview de um cartão elegível e use
seu token na resposta:

```http
POST /v1/learners/pessoal/cards/<ID>/reviews
Authorization: Bearer <chave>
Content-Type: application/json
Idempotency-Key: <UUID da operação>

{
  "rating": "again",
  "expected_version": 0,
  "review_token": "<token do preview>"
}
```

`rating`: `again`, `hard`, `good`, `easy`. A versão é o número de respostas
registradas pelo Anki. O token expira em 15 minutos e pertence ao cartão e versão
de origem. Reenvie exatamente o mesmo corpo e chave se uma resposta se perder:
a resposta original é devolvida sem contar outra revisão. Chaves são únicas por
aluno. Reutilização indevida, versão antiga ou token inválido retornam 409.

A intenção é persistida antes de chamar `answer_card()`. Se o worker reiniciar
após o commit do Anki e antes de salvar a resposta, recupera o resultado pelo
revlog nativo. Intenções sem commit são descartadas antes de novas operações.
O ator Rust termina de consumir a resposta mesmo quando o cliente desconecta.

Histórico: `?after=ID_DO_REVLOG&limit=50`, com `next_cursor`. Os campos `interval`
e `previous_interval` seguem o revlog Anki: positivos em dias e negativos em
segundos. Revisões manuais podem ter `rating="manual"`.

### Áudio

O multipart aceita `question`, `answer`, `deck_id`, `external_id` e `audio`.
Áudio e baralho são opcionais. O limite é 10 MiB, em MP3, WAV, OGG, FLAC, WebM
ou M4A. A assinatura é verificada; a reprodução depende do codec do navegador.
O arquivo é gravado com `Collection.media.write_data()` e referenciado pelo
campo Audio da nota no formato nativo `[sound:...]`.

A interface oferece prévia do arquivo antes de salvar. Sem arquivo, usa a voz
do navegador em inglês, sem gerar arquivo persistente. JSON comum tem limite de
256 KiB; o upload possui limite separado para áudio.

## Estrutura

- `src/engine.rs`: processo worker e protocolo privado serializado.
- `src/api.rs`: HTTP, uploads e validação de transporte.
- `src/web.rs`: interface e controle de acesso local.
- `backend/worker.py`: adaptação para as APIs oficiais do Anki.
- `backend/library.py`: paginação, consultas de leitura e índices derivados.
- `backend/test_worker.py`: testes com coleções e revlog nativos.
- `tests/api.rs`: integração HTTP Rust com o backend real.
- `web/`: interface sem framework ou build JavaScript.

Arquivos web são incorporados ao binário: alterações exigem recompilar Rust.
Alterações no adaptador Python exigem reiniciar o serviço.

Dependência: [anki no PyPI](https://pypi.org/project/anki/), licenciada sob
AGPL-3.0-or-later; [código-fonte oficial](https://github.com/ankitects/anki).
A licença do código próprio do Mnemo ainda não foi definida.
