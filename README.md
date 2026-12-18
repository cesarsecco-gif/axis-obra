# AXIS OBRA — Sistema de Gerenciamento de Obras e Engenharia

Sistema Full-Stack (Node.js/Express + SQLite nativo + React/Vite/Tailwind CSS) para gerenciamento completo de canteiros de obras com controle de acesso por usuário (RBAC).

---

## 🏗️ Módulos

1. **Registro Fotográfico** — fotos por etapa construtiva, local e data; relatório fotográfico A4 (PDF/Excel).
2. **Diário de Obras (RDO, padrão DER/PR)** — calendário, geração em lote a partir das fotos, finalização com bloqueio da folha, reabertura com motivo e histórico.
3. **Registro de Ocorrências** — não conformidades com fotos por fase, prazos, histórico de status, indicadores de SLA e relatórios.
4. **Cadastro de Funcionários** — efetivo CLT/terceirizado/PJ, ASO, NRs e diárias.
5. **Cadastro de Equipamentos** — próprios e locados, custos e manutenção preventiva.
6. **Gestão de Obras** — cadastro das obras, avanço físico e equipe vinculada a cada obra.
7. **Registro de Pluviometria** — chuva em mm por turno, importação de CSV do INMET, gráficos e quadros analíticos.
8. **Configurações** — campos de ocorrência, cabeçalhos dos relatórios, **perfis de acesso** e backup do banco de dados.
9. **Gestão de Contas** — cadastro completo das pessoas (dados pessoais, contato, dados profissionais, acesso, obras, assinatura), convite por e-mail, validade do acesso e simulação de acesso.

### Perfis de acesso (configuráveis)

Em **Configurações › Perfis de Acesso** é possível criar perfis e definir, para cada módulo, as permissões **Ver, Criar, Editar e Excluir** e as **ações especiais** (finalizar/reabrir/gerar RDO em lote, alterar status de ocorrência, ver custos, vincular equipe, importar INMET, gerenciar perfis, backup, redefinir senhas, simular acesso), além da abrangência (somente obras vinculadas ou todas as obras). O servidor confere essas permissões em todas as rotas.

Perfis padrão (podem ser ajustados, não excluídos):

| Perfil | Configuração inicial |
| :--- | :--- |
| `Administrador` | Tudo, em todas as obras. Fixo: não pode ser alterado. |
| `Engenheiro` | Opera as obras vinculadas; finaliza, reabre e exclui RDO; altera configurações de relatórios. |
| `Encarregado` | Registra fotos, RDO (rascunho), ocorrências e pluviometria nas obras vinculadas. Não finaliza nem exclui RDO. |
| `Fiscal` | Somente consulta das obras vinculadas. |

### Acesso

- **Administrador principal:** `cesarsecco@gmail.com` — senha inicial `123456` (**troque no primeiro acesso** em *Alterar Senha*).
- Login por **e-mail e senha** ou por **código de 6 dígitos enviado por e-mail**.
- **Esqueci minha senha:** o usuário recebe um código por e-mail e cria uma nova senha.
- As opções por e-mail exigem SMTP configurado (veja *Variáveis de ambiente*).

---

## 💻 Como Rodar Localmente (No PC)

Requer **Node.js 22.5+** (usa o módulo nativo `node:sqlite`).

```bash
# 1. Instalar dependências do backend e frontend
npm run install:all

# 2. Iniciar o Backend (porta 3001)
npm run start:backend

# 3. Em outro terminal, iniciar o Frontend em modo dev (porta 5173)
npm run start:frontend

# Testes automáticos da API
npm test
```

Sem SMTP configurado, fora de produção, os códigos enviados "por e-mail" aparecem no **terminal do backend**.

---

## ⚙️ Variáveis de ambiente

Veja o arquivo [`.env.example`](.env.example). As principais:

| Variável | Para que serve |
| :--- | :--- |
| `TOKEN_SECRET` | Assinatura das sessões. Se ausente, é gerado e salvo em `backend/data/.token_secret`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Envio dos códigos de acesso e de recuperação de senha. |
| `ADMIN_EMAIL`, `ADMIN_NAME`, `ADMIN_INITIAL_PASSWORD` | Administrador principal criado na inicialização, se ainda não existir. |
| `CORS_ORIGIN` | Só se o frontend for hospedado em outro domínio. |

**Gmail como SMTP:** ative a verificação em duas etapas na conta, gere uma *Senha de app* em <https://myaccount.google.com/apppasswords> e use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER=<seu e-mail>` e `SMTP_PASS=<senha de app>`.

---

## 🚀 Como Hospedar na VPS (Ubuntu / Debian)

### 1. Preparação Inicial na VPS (executado apenas 1 vez)

Conecte-se à sua VPS via SSH e instale o Node.js (v22+) e o PM2:

```bash
# Instalar Node.js 22.x e Git
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git

# Instalar o gerenciador de processos PM2 globalmente
sudo npm install -g pm2

# Criar pasta da aplicação e clonar o repositório do GitHub
sudo mkdir -p /var/www/axis-obra
sudo chown -R $USER:$USER /var/www/axis-obra
git clone git@github.com:cesarsecco-gif/axis-obra.git /var/www/axis-obra
cd /var/www/axis-obra

# Executar o script de deploy
chmod +x deploy.sh
./deploy.sh

# Configurar PM2 para iniciar automaticamente caso a VPS reinicie
pm2 startup
pm2 save
```

A aplicação ficará disponível na porta `3001` (servindo tanto a API quanto o Frontend React compilado).

### 2. Atualização Manual na VPS (se desejar atualizar via comando)

Sempre que quiser atualizar a VPS manualmente:

```bash
cd /var/www/axis-obra
./deploy.sh
```

> **Nota de Segurança dos Dados**: O banco de dados SQLite (`backend/data/axis_obra.db`) e as fotos enviadas (`backend/uploads/`) estão protegidos no `.gitignore` e **não são sobrescritos** ao executar `git pull` ou `./deploy.sh`.

### 3. Deploy Automático pelo GitHub (GitHub Actions)

O repositório traz um modelo de workflow em `deploy/github-actions-deploy.yml`. Copie-o para `.github/workflows/deploy.yml` para ativá-lo. Para que a sua VPS seja atualizada **automaticamente** sempre que você alterar qualquer arquivo pelo GitHub (mesmo pelo celular ou outro computador), adicione os seguintes **Secrets** no seu repositório GitHub (*Settings > Secrets and variables > Actions > New repository secret*):

- `VPS_HOST`: IP ou domínio da sua VPS
- `VPS_USER`: Usuário SSH da VPS (ex: `root` ou `ubuntu`)
- `VPS_SSH_KEY`: Chave privada SSH para conexão na VPS
- `VPS_PORT`: Porta SSH (padrão `22`)
- `VPS_APP_DIR`: Caminho da pasta na VPS (ex: `/var/www/axis-obra`)


## Versão

A versão em execução aparece no menu lateral, abaixo de "Gestão de Engenharia" (mesmo sistema do AXIS Orçamento). Ela vem do `versao.json` na raiz: **a cada PR, adicione uma entrada no topo do `historico`** (na ordem real dos merges, mesmo que o número do PR seja menor que o anterior) com o número do PR, a data, os módulos alterados (`fotos`, `rdo`, `ocorrencias`, `cadastros`, `geral`) e as novidades. A versão fica `v PR.fotos.rdo.ocorrencias.cadastros.geral`; cada casa conta quantas vezes o módulo mudou e nunca zera. Clicar no número abre as novidades.

## Central de Relatórios

Abra a Central pelo menu lateral. O filtro global limita as obras disponíveis. Para comparar sub-obras, selecione a obra principal e marque as sub-obras desejadas na Central. A Central usa os acessos existentes, incluindo a permissão de exportar fotos e ocorrências.

1. Escolha um modelo ou marque as fontes. O período considera a data de registro da ocorrência, da foto, da folha de RDO ou do boletim de chuva. Funcionários e equipamentos mostram o cadastro atual vinculado às obras, sem custos.
2. Ajuste título, cabeçalho, rodapé, indicadores, gráfico e fichas. Para um resumo, desative as fichas. O gráfico conta registros, inclusive quando há vários módulos para uma mesma data.
3. Marque os itens e as fotografias. A busca também restringe o arquivo. Para selecionar alguns itens com buscas diferentes, desmarque todos antes da primeira busca e limpe a busca ao terminar.
4. Confira a prévia A4 e exporte. A prévia usa o gerador PDF. A paginação de Word e Excel depende do aplicativo. Os relatórios internos complementam os documentos oficiais dos módulos.

Os modelos pessoais guardam apresentação, período e fontes no navegador. Períodos relativos são recalculados ao usar o modelo. Obras, textos de busca, registros e fotos individuais precisam ser escolhidos a cada uso. O histórico armazena os dados das últimas 50 exportações locais por conta, sem cópias dos arquivos. Limpar os dados do site apaga essas preferências e o histórico local.
