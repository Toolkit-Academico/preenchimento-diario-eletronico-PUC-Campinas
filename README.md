# Gerenciador do Diário Eletrônico — PUC-Campinas

Userscript para automatizar o preenchimento dos assuntos e comentários no Diário Eletrônico da PUC-Campinas, com suporte à importação de arquivos CSV, revisão manual e preenchimento em lote.

O objetivo é reduzir o trabalho administrativo dos professores, preservando o controle sobre as informações enviadas ao sistema da universidade.

## Funcionalidades

- Extração automática dos assuntos oficiais do plano de ensino.
- Extração das datas e aulas cadastradas no Diário Eletrônico.
- Geração de prompt para normalização dos registros com ferramentas de inteligência artificial.
- Importação e exportação de arquivos CSV.
- Identificação e resolução de divergências de calendário.
- Interface visual para navegação e edição dos registros.
- Suporte a múltiplos assuntos por aula.
- Replicação automática dos conteúdos entre períodos de uma mesma data.
- Edição individual de períodos, quando necessário.
- Comparação entre registros existentes e alterações propostas.
- Armazenamento local de rascunhos por disciplina, turma e semestre.
- Preenchimento em lote com verificação individual dos registros.
- Retomada de execuções interrompidas.
- Exportação de backups e logs de execução.

## Instalação

### 1. Instale uma extensão de gerenciamento de userscripts

| Navegador | Extensão recomendada |
|---|---|
| Mozilla Firefox | Violentmonkey |
| Google Chrome | Tampermonkey |
| Microsoft Edge | Tampermonkey |
| Brave | Tampermonkey |
| Opera | Tampermonkey |

Sites oficiais:

- [Violentmonkey](https://violentmonkey.github.io/)
- [Tampermonkey](https://www.tampermonkey.net/)

Em navegadores baseados em Chromium, pode ser necessário acessar as configurações da extensão e habilitar a opção **Permitir scripts de usuário** (*Allow User Scripts*) ou o modo de desenvolvedor, dependendo da versão do navegador.

### 2. Instale o userscript

1. Abra o arquivo `diario-puc.user.js` deste repositório e copie seu conteúdo.
2. Abra o painel de gerenciamento da extensão instalada.
3. Crie um novo userscript.
4. Substitua todo o código padrão pelo conteúdo copiado.
5. Salve o script e certifique-se de que está habilitado.

### 3. Acesse o Diário Eletrônico

Acesse normalmente o sistema acadêmico da PUC-Campinas e abra o Diário Eletrônico da disciplina desejada.

Caso a página já esteja aberta, atualize-a.

Um botão azul chamado **Gerenciar diário** aparecerá no canto inferior direito da página.

## Como utilizar

### 1. Descoberta

Ao abrir o gerenciador, o script identifica automaticamente a disciplina, a turma, o semestre, os assuntos oficiais do plano de ensino e o calendário de aulas.

Clique em **Copiar prompt para IA** para obter instruções que poderão ser utilizadas em ferramentas como ChatGPT, Claude ou Gemini.

### 2. Preparação dos registros

Cole o prompt gerado na ferramenta de inteligência artificial de sua preferência, juntamente com seus registros de aulas.

Os registros originais podem estar em uma planilha, tabela ou lista textual. Por exemplo:

| Data | Conteúdo ministrado |
|---|---|
| 11/08 | Apresentação da disciplina |
| 13/08 | Introdução aos conceitos fundamentais |
| 18/08 | Exercícios |

A ferramenta deverá produzir um CSV associando os conteúdos aos assuntos oficiais da disciplina.

O uso de inteligência artificial é opcional. O CSV também pode ser elaborado manualmente.

### 3. Importação

Na aba **2. Importação**:

1. Cole o CSV no campo de texto ou selecione um arquivo.
2. Clique em **Pré-visualizar importação**.
3. Confira as alterações propostas.
4. Clique em **Aplicar ao rascunho**.

Por padrão, uma nova importação substitui apenas as datas presentes no CSV, preservando as demais.

Nenhuma alteração é enviada à universidade durante essa etapa.

### 4. Resolução de divergências

Na aba **3. Divergências**, verifique eventuais inconsistências, como:

- Datas presentes no CSV, mas ausentes no diário.
- Datas sem proposta de preenchimento.
- Identificadores de assuntos inválidos.
- Comentários vazios ou registros conflitantes.

As divergências podem ser corrigidas diretamente na interface ou mediante a importação de um novo CSV.

### 5. Revisão

Na aba **4. Revisão**, navegue pelas datas e confira os conteúdos propostos.

É possível modificar comentários, adicionar ou remover assuntos, preservar registros existentes e ignorar datas específicas.

Por padrão, todos os períodos de uma mesma data recebem os mesmos assuntos e comentários. Caso seja necessário registrar conteúdos distintos, utilize a opção **Individualizar aulas**.

Para alterar várias aulas de uma vez, marque as datas na lista lateral ou selecione períodos específicos na data aberta. **Selecionar todas do filtro** inclui todas as aulas das datas exibidas. Escolha a **Ação em lote**, confira a quantidade e confirme a aplicação no rascunho. Cada aula conserva seus assuntos e comentários. A seleção é limpa ao mudar de filtro ou sair da aba.

Os rascunhos são salvos automaticamente no navegador.

### 6. Execução

Na aba **5. Prévia / execução**, confira a comparação entre os registros existentes e as alterações propostas.

Recomenda-se exportar um backup antes de iniciar o preenchimento.

Opcionalmente, utilize **Executar teste de uma agenda** para verificar o funcionamento do script em um único registro antes de executar o lote.

Para iniciar o preenchimento completo, marque a caixa de autorização e clique em **Executar lote**.

O script realizará o preenchimento, salvamento e verificação de cada agenda individualmente.

Evite interagir com a página da universidade durante a execução.

## Formato do CSV

O arquivo deve utilizar codificação UTF-8 e, preferencialmente, ponto e vírgula como separador.

### Formato básico

```csv
data;assunto;comentario
11/08/2026;1;Apresentação da disciplina.
13/08/2026;2;Introdução aos conceitos fundamentais.
18/08/2026;2;Resolução de exercícios.
```

| Coluna | Descrição |
|---|---|
| `data` | Data da aula no formato DD/MM/AAAA. |
| `assunto` | Identificador oficial do assunto no plano de ensino. |
| `comentario` | Descrição do conteúdo ministrado. |

Os identificadores dos assuntos não são necessariamente numéricos. Utilize exatamente os valores apresentados na etapa de descoberta.

### Múltiplos assuntos

Para associar mais de um assunto à mesma data, utilize uma linha por assunto:

```csv
data;assunto;comentario
06/10/2026;3;Estudo de gramáticas livres de contexto.
06/10/2026;4;Introdução aos autômatos com pilha.
```

### Colunas opcionais

O formato completo admite duas colunas adicionais:

```csv
data;assunto;comentario;aula;acao
```

| Coluna | Descrição |
|---|---|
| `aula` | Identificador do período específico. Quando vazio, aplica o conteúdo a todos os períodos da data. |
| `acao` | Define o comportamento do script para o registro. |

Valores aceitos para `acao`:

| Valor | Comportamento |
|---|---|
| Vazio ou `preencher` | Preenche ou atualiza o registro. |
| `manter` | Preserva o conteúdo existente. |
| `ignorar` | Exclui o registro do preenchimento automatizado. |

Exemplo:

```csv
data;assunto;comentario;acao
11/08/2026;INTRO;Apresentação da disciplina.;preencher
13/08/2026;FUND;Resolução de exercícios.;
18/08/2026;;;ignorar
20/08/2026;;;manter
```

Os identificadores utilizados nos exemplos são ilustrativos.

Campos contendo ponto e vírgula, aspas ou quebras de linha devem ser delimitados por aspas duplas.

## Interrupções e retomada

Caso o script encontre um erro durante a execução, o preenchimento será interrompido para evitar alterações indevidas.

Para retomar:

1. Feche o gerenciador e eventuais janelas de alteração abertas.
2. Confira o registro que apresentou erro.
3. Atualize a página, se necessário.
4. Reabra o gerenciador e execute novamente o lote.

Não é necessário importar novamente o CSV. Os registros que já correspondem à proposta não serão alterados novamente.

## Armazenamento e privacidade

O script é executado localmente no navegador, utilizando a sessão autenticada do próprio professor.

- Não solicita credenciais da universidade.
- Não depende de servidores externos próprios.
- Não possui integração direta com serviços de inteligência artificial.
- Armazena rascunhos, backups e histórico de execução no `localStorage` do navegador.

Os rascunhos permanecem disponíveis após recarregar a página ou fechar o navegador, desde que os dados locais do site sejam preservados.

Evite incluir informações pessoais de alunos ao utilizar ferramentas externas de inteligência artificial.

## Limitações

O script depende da estrutura interna do Diário Eletrônico da PUC-Campinas. Alterações no sistema acadêmico podem comprometer seu funcionamento.

O funcionamento foi validado no Firefox com Violentmonkey. Outros navegadores e extensões podem exigir configurações adicionais e ainda não foram integralmente testados.

## Aviso

Este projeto é uma ferramenta auxiliar independente e não possui vínculo oficial com a PUC-Campinas.

O preenchimento automatizado não substitui a responsabilidade do professor pela conferência, exatidão e adequação dos registros acadêmicos.

Utilize a ferramenta com cautela, revise todas as alterações propostas e mantenha backups dos registros originais.
