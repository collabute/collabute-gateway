# TypeScript & ESLint Report - Collabute Services
**Generated:** February 3, 2026

## Executive Summary

| Service | TypeScript Status | ESLint Status | Total Issues |
|---------|------------------|---------------|--------------|
| **collabute-gateway** | ✅ PASS | ❌ **51 errors** | 51 |
| **collabute-meeting-service** | ✅ PASS | ❌ **Config Missing** | N/A |
| **collabute-task-management-service** | ✅ PASS | ❌ **Config Missing** | N/A |
| **collabute-communication-service** | ✅ PASS | ❌ **Config Missing** | N/A |

---

## 1. collabute-gateway

### TypeScript Check
✅ **PASS** - No type errors found
- Command: `tsc --noEmit`
- Status: Clean

### ESLint Check
❌ **FAIL** - 51 errors found

**Error Breakdown:**
- **Prettier formatting issues:** 48 errors (94%)
- **TypeScript unused variables:** 3 errors (6%)

**Files with Issues:**

#### Prettier Formatting (48 errors)
1. `src/agent-preferences/agent-preferences.service.ts` - 1 error
2. `src/auth/auth.controller.ts` - 7 errors
3. `src/config/env.ts` - 1 error
4. `src/context-graph/internal-context.controller.ts` - 3 errors
5. `src/context-graph/services/context-graph-consumer.service.ts` - 1 error
6. `src/context-graph/services/memory-injector.service.ts` - 20 errors
7. `src/context-graph/services/org-context.service.ts` - 1 error
8. `src/context-graph/services/user-preference.service.ts` - 1 error
9. `src/insight-engine/services/memory-analytics.service.ts` - 6 errors
10. `src/insight-engine/services/team-insights.service.ts` - 1 error
11. `src/insight-engine/services/topic-intelligence.service.ts` - 1 error

#### TypeScript Unused Variables (3 errors)
1. `src/context-graph/services/memory-injector.service.ts:40` - `userId` is assigned but never used
2. `src/insight-engine/services/digest-generator.service.ts:4` - `user` is defined but never used
3. `src/insight-engine/services/digest-generator.service.ts:5` - `eq` is defined but never used

**Fix Command:**
```bash
cd collabute-gateway && bun run lint
```
*Note: The lint script includes `--fix` flag which will auto-fix 48 prettier errors*

---

## 2. collabute-meeting-service

### TypeScript Check
✅ **PASS** - No type errors found
- Command: `tsc --noEmit --incremental false`
- Status: Clean
- Note: Had permission issues with incremental build cache, resolved by disabling incremental mode

### ESLint Check
❌ **FAIL** - ESLint configuration file missing

**Issue:**
- ESLint v9.39.2 is installed but requires `eslint.config.js` (new flat config format)
- No `.eslintrc.*` or `eslint.config.*` file found
- Package.json has lint script: `eslint "{src,apps,libs,test}/**/*.ts" --fix`

**Recommendation:**
Create `eslint.config.js` or migrate from old format. The service uses ESLint v9 which requires the new flat config format.

---

## 3. collabute-task-management-service

### TypeScript Check
✅ **PASS** - No type errors found
- Command: `tsc --noEmit --incremental false`
- Status: Clean
- Note: Had permission issues with incremental build cache, resolved by disabling incremental mode

### ESLint Check
❌ **FAIL** - ESLint configuration file missing

**Issue:**
- ESLint v9.39.2 is installed but requires `eslint.config.js` (new flat config format)
- No `.eslintrc.*` or `eslint.config.*` file found
- Package.json has lint script: `eslint "{src,apps,libs,test}/**/*.ts" --fix`

**Recommendation:**
Create `eslint.config.js` or migrate from old format. The service uses ESLint v9 which requires the new flat config format.

---

## 4. collabute-communication-service

### TypeScript Check
✅ **PASS** - No type errors found
- Command: `tsc --noEmit`
- Status: Clean

### ESLint Check
❌ **FAIL** - ESLint configuration file missing

**Issue:**
- ESLint v9.39.2 is installed but requires `eslint.config.js` (new flat config format)
- No `.eslintrc.*` or `eslint.config.*` file found
- Package.json has lint script: `eslint "{src,apps,libs,test}/**/*.ts" --fix`

**Recommendation:**
Create `eslint.config.js` or migrate from old format. The service uses ESLint v9 which requires the new flat config format.

---

## Recommendations

### Immediate Actions

1. **collabute-gateway:**
   - Run `bun run lint` to auto-fix 48 prettier formatting errors
   - Manually fix 3 unused variable errors:
     - Remove or use `userId` in `memory-injector.service.ts:40`
     - Remove unused imports `user` and `eq` in `digest-generator.service.ts:4-5`

2. **collabute-meeting-service, collabute-task-management-service, collabute-communication-service:**
   - Create ESLint configuration files (`eslint.config.js`) using ESLint v9 flat config format
   - Consider copying and adapting the gateway's ESLint config as a starting point
   - Or downgrade ESLint to v8 if you prefer the old `.eslintrc.js` format

### Long-term Actions

1. **Standardize ESLint configuration** across all services
2. **Add pre-commit hooks** to run linting automatically
3. **Configure CI/CD** to fail builds on lint/type errors
4. **Consider using a shared ESLint config** package for consistency

---

## Detailed Error List

### collabute-gateway ESLint Errors

<details>
<summary>Click to expand full error list</summary>

```
/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/agent-preferences/agent-preferences.service.ts
  3:9  error  Replace `⏎··agentPreference,⏎··AGENT_CATEGORIES,⏎··type·AgentCategory,⏎` with `·agentPreference,·AGENT_CATEGORIES,·type·AgentCategory·`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/auth/auth.controller.ts
   79:59  error  Replace `⏎········await·this.checkOnboardingStatus(payload.sub,·organizationId` with `·await·this.checkOnboardingStatus(⏎········payload.sub,⏎········organizationId,⏎······`              prettier/prettier
  230:59  error  Replace `⏎········await·this.checkOnboardingStatus(tokenData.user.id,·organizationId` with `·await·this.checkOnboardingStatus(⏎········tokenData.user.id,⏎········organizationId,⏎······`  prettier/prettier
  307:1   error  Delete `······`                                                                                                                                                                            prettier/prettier
  321:18  error  Delete `·`                                                                                                                                                                                 prettier/prettier
  323:34  error  Replace `·` with `,`                                                                                                                                                                       prettier/prettier
  336:1   error  Delete `········`                                                                                                                                                                          prettier/prettier
  343:1   error  Delete `··········`                                                                                                                                                                        prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/config/env.ts
  23:23  error  Replace `⏎····`.env.${nodeEnv}.local`,⏎····`.env.${nodeEnv}`,⏎····'.env.local',⏎····'.env',⏎··` with ``.env.${nodeEnv}.local`,·`.env.${nodeEnv}`,·'.env.local',·'.env'`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/context-graph/internal-context.controller.ts
  375:31  error  Replace `⏎········'Embedding·service·not·configured',⏎········HttpStatus.SERVICE_UNAVAILABLE,⏎······` with `'Embedding·service·not·configured',·HttpStatus.SERVICE_UNAVAILABLE`                                                             prettier/prettier
  415:31  error  Replace `⏎········`Unsupported·intentType:·${body.intentType}`,⏎········HttpStatus.BAD_REQUEST,⏎······` with ``Unsupported·intentType:·${body.intentType}`,·HttpStatus.BAD_REQUEST`                                                         prettier/prettier
  449:9   error  Replace `!body.suggestionId·||·!body.organizationId·||·!body.userId·||·!body.action·||·!body.ruleId` with `⏎······!body.suggestionId·||⏎······!body.organizationId·||⏎······!body.userId·||⏎······!body.action·||⏎······!body.ruleId⏎····`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/context-graph/services/context-graph-consumer.service.ts
  864:21  error  Replace ``Created·feedback·Outcome·for·suggestion·${suggestionId}:·${action}·rule=${ruleId}`` with `⏎······`Created·feedback·Outcome·for·suggestion·${suggestionId}:·${action}·rule=${ruleId}`,⏎····`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/context-graph/services/memory-injector.service.ts
   40:13  error  'userId' is assigned a value but never used                                                                                                                                                                                                                                                                                                                                                    @typescript-eslint/no-unused-vars
  132:28  error  Replace `·sections.length·>·0⏎········?·`#·Organizational·Memory\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Organizational·Memory\n\n${sections.join('\n\n')}``                                                                                                                                                                                             prettier/prettier
  148:20  error  Replace `⏎········?·this.getSemanticMeetings(ctx.organizationId,·ctx.embedding,·3,·true)⏎·······` with `·?·this.getSemanticMeetings(ctx.organizationId,·ctx.embedding,·3,·true)`                                                                                                                                                                                                               prettier/prettier
  173:28  error  Replace `·sections.length·>·0⏎········?·`#·Related·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Related·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                                         prettier/prettier
  194:21  error  Replace ``##·Org·Terminology\nUse·these·terms·consistently:·${ctx.orgContext.terminology.join(',·')}`` with `⏎········`##·Org·Terminology\nUse·these·terms·consistently:·${ctx.orgContext.terminology.join(',·')}`,⏎······`                                                                                                                                                                    prettier/prettier
  197:21  error  Replace ``##·Related·Past·Meetings\n${meetings.map((m)·=>·`-·"${m.title}":·${m.summary·??·'no·summary'}`).join('\n')}`` with `⏎········`##·Related·Past·Meetings\n${meetings.map((m)·=>·`-·"${m.title}":·${m.summary·??·'no·summary'}`).join('\n')}`,⏎······`                                                                                                                                  prettier/prettier
  207:28  error  Replace `·sections.length·>·0⏎········?·`#·Summary·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Summary·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                                         prettier/prettier
  226:21  error  Replace ``Recent·meeting·titles·for·consistency:\n${recentTitles.map((t)·=>·`-·${t}`).join('\n')}`` with `⏎········`Recent·meeting·titles·for·consistency:\n${recentTitles.map((t)·=>·`-·${t}`).join('\n')}`,⏎······`                                                                                                                                                                          prettier/prettier
  246:21  error  Replace ``##·Existing·Topics·(reuse·these·names·when·applicable,·avoid·duplicates)\n${topics.map((t)·=>·`-·${t.name}`).join('\n')}`` with `⏎········`##·Existing·Topics·(reuse·these·names·when·applicable,·avoid·duplicates)\n${topics.map((t)·=>·`-·${t.name}`).join('\n')}`,⏎······`                                                                                                        prettier/prettier
  278:21  error  Replace ``##·Existing·Decisions·(avoid·duplicates)\n${decisions.map((d)·=>·`-·[${d.decisionType}]·${d.title}:·${d.description}`).join('\n')}`` with `⏎········`##·Existing·Decisions·(avoid·duplicates)\n${decisions.map((d)·=>·`-·[${d.decisionType}]·${d.title}:·${d.description}`).join('\n')}`,⏎······`                                                                                    prettier/prettier
  318:21  error  Replace ``##·User·Patterns\nPriority·bias:·${enrichedPatterns.priorityBias·??·'neutral'},·Avg·modification·rate:·${enrichedPatterns.averageModificationRate?.toFixed(2)·??·'unknown'}`` with `⏎········`##·User·Patterns\nPriority·bias:·${enrichedPatterns.priorityBias·??·'neutral'},·Avg·modification·rate:·${enrichedPatterns.averageModificationRate?.toFixed(2)·??·'unknown'}`,⏎······`  prettier/prettier
  321:21  error  Replace ``##·Suppressed·Rules·(user·rarely·acts·on·these)\n${preferences.suppressedRules.join(',·')}`` with `⏎········`##·Suppressed·Rules·(user·rarely·acts·on·these)\n${preferences.suppressedRules.join(',·')}`,⏎······`                                                                                                                                                                    prettier/prettier
  324:21  error  Replace ``##·Boosted·Rules·(user·frequently·acts·on·these)\n${preferences.boostedRules.join(',·')}`` with `⏎········`##·Boosted·Rules·(user·frequently·acts·on·these)\n${preferences.boostedRules.join(',·')}`,⏎······`                                                                                                                                                                        prettier/prettier
  337:28  error  Replace `·sections.length·>·0⏎········?·`#·Suggestion·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Suggestion·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                                   prettier/prettier
  367:21  error  Replace ``##·User·Preferences\nPriority·bias:·${enrichedPatterns.priorityBias·??·'neutral'}`` with `⏎········`##·User·Preferences\nPriority·bias:·${enrichedPatterns.priorityBias·??·'neutral'}`,⏎······`                                                                                                                                                                                      prettier/prettier
  386:28  error  Replace `·sections.length·>·0⏎········?·`#·Generation·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Generation·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                                   prettier/prettier
  421:28  error  Replace `·sections.length·>·0⏎········?·`#·Triage·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Triage·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                                           prettier/prettier
  453:28  error  Replace `·sections.length·>·0⏎········?·`#·Message·Evaluation·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Message·Evaluation·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                   prettier/prettier
  474:21  error  Replace ``##·Recent·Decisions\n${decisions.map((d)·=>·`-·${d.title}·(${d.decisionType})`).join('\n')}`` with `⏎········`##·Recent·Decisions\n${decisions.map((d)·=>·`-·${d.title}·(${d.decisionType})`).join('\n')}`,⏎······`                                                                                                                                                                  prettier/prettier
  477:21  error  Replace ``##·Pending·Tasks\n${tasks.map((t)·=>·`-·${t.title}·[${t.status}]·${t.priority}`).join('\n')}`` with `⏎········`##·Pending·Tasks\n${tasks.map((t)·=>·`-·${t.title}·[${t.status}]·${t.priority}`).join('\n')}`,⏎······`                                                                                                                                                                prettier/prettier
  487:28  error  Replace `·sections.length·>·0⏎········?·`#·Meeting·Prep·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Meeting·Prep·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                           prettier/prettier
  536:28  error  Replace `·sections.length·>·0⏎········?·`#·Cross-Domain·Context\n\n${sections.join('\n\n')}`⏎·······` with `⏎········sections.length·>·0·?·`#·Cross-Domain·Context\n\n${sections.join('\n\n')}``                                                                                                                                                                                               prettier/prettier
  767:30  error  Replace `⏎····userId:·string,⏎····orgId:·string,⏎····limit:·number,⏎··` with `userId:·string,·orgId:·string,·limit:·number`                                                                                                                                                                                                                                                                    prettier/prettier
  833:41  error  Replace `⏎····meetingId:·string,⏎····orgId:·string,⏎··` with `meetingId:·string,·orgId:·string`                                                                                                                                                                                                                                                                                                prettier/prettier
  900:25  error  Insert `⏎·······`                                                                                                                                                                                                                                                                                                                                                                              prettier/prettier
  901:27  error  Insert `⏎·······`                                                                                                                                                                                                                                                                                                                                                                              prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/context-graph/services/org-context.service.ts
  183:39  error  Replace `string,·{·sent:·number;·skipped:·number;·rate:·number;·volume:·number·}` with `⏎········string,⏎········{·sent:·number;·skipped:·number;·rate:·number;·volume:·number·}⏎······`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/context-graph/services/user-preference.service.ts
  84:33  error  Replace `⏎······...Object.keys(sendCountByRule),⏎······...Object.keys(skipCountByRule),⏎····` with `...Object.keys(sendCountByRule),·...Object.keys(skipCountByRule)`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/insight-engine/services/digest-generator.service.ts
  4:10  error  'user' is defined but never used  @typescript-eslint/no-unused-vars
  5:10  error  'eq' is defined but never used    @typescript-eslint/no-unused-vars

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/insight-engine/services/memory-analytics.service.ts
   75:15  error  Replace `·totalNodes:·0,·nodesByType:·[],·tierDistribution:·[],·expiringIn7Days:·0,·embeddingCoverage:·{·withEmbedding:·0,·withoutEmbedding:·0·}` with `⏎········totalNodes:·0,⏎········nodesByType:·[],⏎········tierDistribution:·[],⏎········expiringIn7Days:·0,⏎········embeddingCoverage:·{·withEmbedding:·0,·withoutEmbedding:·0·},⏎·····`  prettier/prettier
  104:26  error  Replace `·typeof·r.get('avgWeight')·===·'number'·?·r.get('avgWeight')·as·number` with `⏎··········typeof·r.get('avgWeight')·===·'number'·?·(r.get('avgWeight')·as·number)`                                                                                                                                                                       prettier/prettier
  111:32  error  Replace `·count:·existing.count·+·count,·totalWeight:·existing.totalWeight·+·avgWeight·*·count` with `⏎··········count:·existing.count·+·count,⏎··········totalWeight:·existing.totalWeight·+·avgWeight·*·count,⏎·······`                                                                                                                        prettier/prettier
  122:87  error  Replace `·tier,·count` with `⏎········tier,⏎········count,⏎·····`                                                                                                                                                                                                                                                                                prettier/prettier
  153:15  error  Replace `·totalNodes:·0,·nodesByType:·[],·tierDistribution:·[],·expiringIn7Days:·0,·embeddingCoverage:·{·withEmbedding:·0,·withoutEmbedding:·0·}` with `⏎········totalNodes:·0,⏎········nodesByType:·[],⏎········tierDistribution:·[],⏎········expiringIn7Days:·0,⏎········embeddingCoverage:·{·withEmbedding:·0,·withoutEmbedding:·0·},⏎·····`  prettier/prettier
  232:33  error  Replace `string,·{·recent:·{·sent:·number;·total:·number·};·older:·{·sent:·number;·total:·number·}·}` with `⏎········string,⏎········{·recent:·{·sent:·number;·total:·number·};·older:·{·sent:·number;·total:·number·}·}⏎······`                                                                                                                 prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/insight-engine/services/team-insights.service.ts
  115:1  error  Delete `⏎`  prettier/prettier

/Users/behroozshahabedin/Documents/builds/collabute-gateway/src/insight-engine/services/topic-intelligence.service.ts
  115:1  error  Delete `⏎`  prettier/prettier
```

</details>

---

## Conclusion

All services pass TypeScript type checking, which is excellent. However, there are ESLint issues:

1. **collabute-gateway** has 51 linting errors (mostly formatting) that can be auto-fixed
2. **Three other services** need ESLint configuration files to enable linting

The codebase is in good shape from a type safety perspective, but linting needs attention to maintain code quality and consistency.
