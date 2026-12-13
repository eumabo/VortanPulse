// Estado compartilhado entre main.js e os módulos. main.js preenche `data`, `supabase`,
// `save`, `toast` e `render`; os módulos leem sempre de `store.*` no momento do uso.
export const store = {
  data: null,
  supabase: null,
  workspaceId: null,
  user: null,
  logo: { path: '', url: '', dataUrl: '' },
  state: {
    query: '', quoteFilter: 'Todos', recoveryFilter: '30', editingQuote: null,
    quoteDraftClient: null, txDraft: null, afterClient: null,
    finFilter: 'Todos', finMonth: null,
    taskView: 'tarefas', taskFilter: 'Abertas', taskProject: '',
    agendaMonth: null, agendaDay: null,
    reportPeriod: 'mes', reportFrom: '', reportTo: ''
  },
  save: () => {}, toast: () => {}, render: () => {}
};
