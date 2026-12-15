import { join } from 'node:path';
import type { PuniNodeVerify } from './contract';
import { ensureImage } from './container-images.resource';
import { controllerArguments } from './controller-run';
import type { PuniConvergePlayTools } from './converge-play.resource';
import { placementVar } from './placement';
import { nodeTypes } from './nodes';
import { refuseRoleConstants, setUpReach } from './play-reach.resource';
import { joinCaseFiles } from './case-files';
import { caseFilePath, type PuniCaseScope, readCaseFile } from './verify-cases';
import {
  playbookRoles,
  playbookVars,
  verifyExtraVars,
  verifyPlayEnv,
  verifyPlayProblem,
  verifyVarsProblem,
} from './verify-inputs';
import { baselinePath, readBaseline, readVerifyRun } from './verify-report';

/**
 * Runs `infra/ansible/tests/verify.yml` of one commit on a node, reached as a preview of it is: the same
 * controller image, pinned machine and host keys, and agentproxy rule. It reads and changes
 * nothing; puni judges its report against the type's case file and the image's baseline.
 */
export function createNodeVerify(tools: PuniConvergePlayTools): PuniNodeVerify {
  const { fileSystem, processRunner, refuse } = tools;
  return async (target, run, env) => {
    const read = tools.node(target);
    const vars = tools.varsOf(target);
    return tools.withTree(target.cwd, run.commit, async (directory, ansible) => {
      refuseRoleConstants(tools, target, vars.vars, ansible);
      const placement = tools.placementOf(target, run.commit);
      const type = nodeTypes.find((known) => known === read.type);
      if (type === undefined)
        return refuse(`${read.name} has the type ${read.type}, which no playbook serves`);
      const readScope = (scope: PuniCaseScope) => {
        const path = join(ansible, caseFilePath(scope));
        if (!fileSystem.exists(path)) {
          refuse(
            `${caseFilePath(scope)} is missing from infra/ansible, so a ${type} node lacks its cases`,
          );
        }
        return readCaseFile(path, fileSystem.readText(path), scope);
      };
      const file = joinCaseFiles(readScope('common'), readScope(type));
      // The play runs in normal mode, so a commit's play that could change the node never runs.
      const play = join(ansible, 'tests', 'verify.yml');
      if (!fileSystem.exists(play)) refuse('tests/verify.yml is missing from infra/ansible');
      const playProblem = verifyPlayProblem(fileSystem.readText(play));
      if (playProblem !== undefined) refuse(`tests/verify.yml may not run: ${playProblem}`);
      const varsProblem = vars.vars === undefined ? undefined : verifyVarsProblem(vars.vars);
      if (varsProblem !== undefined) refuse(varsProblem);
      const baselineFile = join(ansible, baselinePath);
      if (!fileSystem.exists(baselineFile)) refuse(`${baselinePath} is missing from infra/ansible`);
      const baseline = readBaseline(baselineFile, fileSystem.readText(baselineFile));
      const playbook = fileSystem.readText(join(ansible, 'playbooks', `${read.type}.yml`));
      const roleFiles = (kind: 'defaults' | 'vars') =>
        playbookRoles(playbook)
          .map((role) => `roles/${role}/${kind}/main.yml`)
          .filter((path) => fileSystem.exists(join(ansible, path)))
          .map((path) => `/work/${path}`);
      const image = ensureImage(
        { processRunner, fileSystem },
        'puni-ansible-controller',
        join(ansible, 'controller'),
      );
      const pinned = tools.machineOf(read, target.inventory);
      if ('refused' in pinned) return refuse(pinned.refused);
      const files = join(directory, 'puni');
      const { mounts, connection } = setUpReach(tools, {
        ...{ read, machine: pinned.machine, files, actor: env.actor.kind },
        applying: false,
      });
      // The play's inputs, written as given: Ansible reads them, and they hold no failure text.
      if (vars.vars !== undefined) {
        // eslint-disable-next-line puni/scrubbed-writes -- the owner's Ansible variables, as converge writes them
        fileSystem.write(join(files, 'vars.json'), JSON.stringify(vars.vars));
      }
      // eslint-disable-next-line puni/scrubbed-writes -- how the controller reaches the node
      fileSystem.write(join(files, 'connection.json'), JSON.stringify(connection));
      // eslint-disable-next-line puni/scrubbed-writes -- the playbook's own vars, templates kept
      fileSystem.write(join(files, 'play-vars.json'), JSON.stringify(playbookVars(playbook)));
      fileSystem.write(
        join(files, 'verify.json'),
        // eslint-disable-next-line puni/scrubbed-writes -- the case file's probes and lists, templates kept
        JSON.stringify(
          verifyExtraVars(
            file,
            { defaults: roleFiles('defaults'), vars: roleFiles('vars') },
            '/puni/play-vars.json',
          ),
        ),
      );
      const argv = controllerArguments({
        ...{ image, node: read.name, ansible, files, mounts },
        env: verifyPlayEnv(run.telemetry.endpoint),
        command: [
          ...['ansible-playbook', '--inventory', '/puni/inventory.yml', 'tests/verify.yml'],
          ...(vars.vars === undefined ? [] : ['--extra-vars', '@/puni/vars.json']),
          ...['--extra-vars', '@/puni/connection.json', '--extra-vars', '@/puni/verify.json'],
          // The labels a case expects are those the play was handed.
          ...(placement === undefined
            ? []
            : ['--extra-vars', JSON.stringify({ [placementVar]: placement })]),
        ],
      });
      const done = await tools.runContainer(
        read.name,
        argv,
        directory,
        run.signal,
        () => undefined,
      );
      const log = tools.writeLog(read.name, 'verify', done);
      if (done.kind === 'unstarted') return refuse(`docker could not start; see ${log}`);
      return {
        readout: readVerifyRun(read.name, done, file, baseline),
        scenarios: file.scenarios,
        log,
        varsSha256: vars.sha256,
        machine: pinned.machine,
      };
    });
  };
}
