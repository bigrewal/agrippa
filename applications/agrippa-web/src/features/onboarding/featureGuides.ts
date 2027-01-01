export type GuideItem = { title: string; description: string };

export function ticketGuide(hosted: boolean, codingAvailable: boolean): GuideItem[] {
  return [
    ...(hosted ? [{
      title: 'My tickets',
      description: codingAvailable
        ? 'See issues assigned to you in Jira. Choose Start work to open a Codex chat linked to the issue.'
        : 'Connect your Jira account to see issues assigned to you and open them in Jira.',
    }] : []),
    {
      title: 'Jira drafts',
      description: 'Ask Codex to draft a new issue in chat. Edit its summary and acceptance criteria here, then choose Create in Jira when it’s ready.',
    },
    {
      title: 'Proposals',
      description: codingAvailable
        ? 'Use Import from Jira with an issue key or link. Review and approve the scope before Codex starts coding, then review the resulting patch.'
        : 'Use Import from Jira with an issue key or link. Open the proposal to review the imported requirements and track the work.',
    },
    {
      title: 'Analytics',
      description: 'Pick a Jira project and optionally a sprint. Compare estimated and actual effort, then use Explain with Codex to interpret the report.',
    },
  ];
}

export function knowledgeGuide(hosted: boolean): GuideItem[] {
  return [
    {
      title: 'Documents',
      description: hosted
        ? 'Upload a spec for Codex to cite in chat. Open a citation to see the source text or figure. Use Share to grant someone access.'
        : 'Upload a spec for Codex to cite in chat. Open a citation to check the original source.',
    },
    {
      title: hosted ? 'Atlassian' : 'Confluence',
      description: hosted
        ? 'Connect your Atlassian account and pick a site. Codex can cite the Jira issues and Confluence pages you can access.'
        : 'Connect your Atlassian account and pick a site. Codex can cite the Confluence pages you can access.',
    },
    {
      title: 'Requirements',
      description: 'Start a New extraction from uploaded documents. Check the citations and edit or select candidates before publishing to Jira or Jama when connected.',
    },
    {
      title: 'Jama Connect',
      description: 'When Jama is configured, search project requirements and follow links to related items.',
    },
    {
      title: 'CodeSense',
      description: 'When enabled, ask Codex in chat to find relevant code and cite files from repositories you can access.',
    },
  ];
}

export function sprintGuide(hosted: boolean): GuideItem[] {
  return [
    {
      title: 'New plan',
      description: 'Set the sprint dates and working hours per day. A plan can be saved while you’re still gathering inputs.',
    },
    {
      title: 'Work',
      description: 'Add issues by Jira key, then set estimates and required skills. With Jira connected, Codex can find issues and suggest missing estimates.',
    },
    {
      title: 'Team',
      description: hosted
        ? 'Add people or load a saved roster. Set each person’s skills, capacity, and days off so the schedule reflects who’s available.'
        : 'Add people and set their skills, capacity, and days off so the schedule reflects who’s available.',
    },
    {
      title: 'Dependencies',
      description: 'Put related issues in order. For example, schedule an API change before the UI work that uses it.',
    },
    {
      title: 'Schedule',
      description: 'Generate a schedule to see assignments, capacity, and unscheduled work. With Jira write access, review labels and estimates before publishing them.',
    },
  ];
}
