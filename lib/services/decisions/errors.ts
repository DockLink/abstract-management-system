/**
 * A business-rule violation in the decisions module. Routes turn it into a
 * 422 with the message shown to the admin; anything else stays a 500.
 */
export class DecisionRuleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionRuleError";
  }
}

export function isDecisionRuleError(err: unknown): err is DecisionRuleError {
  return err instanceof DecisionRuleError;
}
