import agents from './agents.json'
import assistant from './assistant.json'
import calendar from './calendar.json'
import chat from './chat.json'
import contacts from './contacts.json'
import core from './core.json'
import decisions from './decisions.json'
import email from './email.json'
import library from './library.json'
import matters from './matters.json'
import search from './search.json'
import settings from './settings.json'
import tasks from './tasks.json'
import teams from './teams.json'

const common: typeof core &
  typeof email &
  typeof settings &
  typeof matters &
  typeof chat &
  typeof agents &
  typeof contacts &
  typeof calendar &
  typeof library &
  typeof search &
  typeof teams &
  typeof decisions &
  typeof assistant &
  typeof tasks = {
  ...core,
  ...email,
  ...settings,
  ...matters,
  ...chat,
  ...agents,
  ...contacts,
  ...calendar,
  ...library,
  ...search,
  ...teams,
  ...decisions,
  ...assistant,
  ...tasks
}

export default common
