/** Every error this library throws. None quotes a prompt, a reply, an environment value or provider output. */
export class RuntimeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = new.target.name
  }
}

export class AgentNotConfigured extends RuntimeError {
  constructor(agent: string) {
    super(`The model's agent, ${agent}, has no options in this runtime.`)
  }
}

export class OpenFailed extends RuntimeError {
  constructor() {
    super('The agent could not open the session.')
  }
}

export class TurnInProgress extends RuntimeError {
  constructor() {
    super('A turn is already in progress.')
  }
}

export class SessionClosed extends RuntimeError {
  constructor() {
    super('The session is closed.')
  }
}
