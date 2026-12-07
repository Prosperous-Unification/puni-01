import { compareBytes } from './byte-order';
import type { PuniCheckoutFiles, PuniProjectScopeResource } from './contract';
import { PuniProjectNameShared, PuniProjectUnknown, PuniRootProjectMissing } from './failures';
import { type PuniRepositoryProject, repositoryScope } from './ownership';
import { nameProject, readProjectFiles } from './project-files';

function listProjects(files: PuniCheckoutFiles): PuniRepositoryProject[] {
  const projects = readProjectFiles(files, repositoryScope).flatMap((file) => {
    const name = nameProject(file);
    return name === undefined ? [] : [{ name, directory: file.directory }];
  });
  for (const [index, project] of projects.entries()) {
    const twin = projects.findIndex((other) => other.name === project.name);
    if (twin !== index) {
      throw new PuniProjectNameShared({
        details: {
          rule: 'repository.projects',
          path: `${project.directory}/project.json`,
          name: project.name,
          first: projects[twin]?.directory ?? '',
          second: project.directory,
        },
      });
    }
  }
  return projects.sort((left, right) => compareBytes(left.directory, right.directory));
}

/** The {@link PuniProjectScopeResource}. */
export function createProjectScope(): PuniProjectScopeResource {
  return {
    list: listProjects,
    resolve(files, name) {
      const projects = listProjects(files);
      if (!projects.some((project) => project.directory === '.')) {
        throw new PuniRootProjectMissing({
          details: { rule: 'repository.projects', path: 'project.json' },
        });
      }
      const project = projects.find((candidate) => candidate.name === name);
      if (project === undefined) {
        const known = projects.map((candidate) => candidate.name).join(', ');
        throw new PuniProjectUnknown({ details: { name, known } });
      }
      return { kind: 'project', project, projects };
    },
  };
}
