import { Annotation, Command, END, interrupt, Send, START, StateGraph } from '@langchain/langgraph';
import { PuniBunSqliteCheckpointer } from './bun-sqlite-checkpointer.repository';

/**
 * One phase of a LangGraph run over the checkpointer at the path in `argv[2]`, in a process of
 * its own: `start` runs a fan-out then pauses at `ask`; `resume` resumes it with a reply. Prints
 * where the run stands as one JSON line.
 */
const [path = '', phase = ''] = process.argv.slice(2);

const State = Annotation.Root({
  done: Annotation<string[]>({ reducer: (left, right) => [...left, ...right], default: () => [] }),
  reply: Annotation<unknown>({ reducer: (_, next) => next, default: () => null }),
});

const saver = new PuniBunSqliteCheckpointer(path);
const graph = new StateGraph(State)
  .addNode('work', (input: { part: string }) => ({ done: [`work ${input.part}`] }))
  .addNode('ask', () => ({ reply: interrupt('passed?') }))
  .addConditionalEdges(START, () => ['a', 'b'].map((part) => new Send('work', { part })), ['work'])
  .addEdge('work', 'ask')
  .addEdge('ask', END)
  .compile({ checkpointer: saver });
const config = { configurable: { thread_id: 'run-1' } };

const out =
  phase === 'start'
    ? await graph.invoke({}, config)
    : await graph.invoke(new Command({ resume: { passed: true } }), config);
const state = await graph.getState(config);
const asked = state.tasks.flatMap((task) => task.interrupts.map((pause) => pause.value as unknown));
console.log(
  JSON.stringify({
    next: state.next,
    ...(asked.length > 0 ? { asked: asked[0] } : { reply: out.reply }),
    done: out.done,
  }),
);
saver.close();
