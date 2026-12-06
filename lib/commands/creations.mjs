// Creation lifecycle beyond source: trash and untrash, sharing, usage.
import {fail, usage, request, print, table, when} from "../core.mjs";
import {findCreation} from "../creations.mjs";
import {deployed} from "../source.mjs";

const of = creation => ({artifact_id: creation.artifact_id});

export const commands = {
  trash: {
    usage: "rokku trash <creation>                         move a creation to the trash (rokku untrash brings it back)",
    async run(config, [ref]) {
      const creation = await findCreation(config, ref, {exact: true});
      const result = await request(config, "POST /v1/agents/{agent_id}/artifacts/{artifact_id}/trash", {params: of(creation),
        body: {expected_lifecycle_revision: creation.lifecycle_revision}});
      print(`${creation.title} is in the trash${result.purge_after ? ` until ${when(result.purge_after)}` : ""}. Bring it back with: rokku untrash ${creation.artifact_id}`);
    },
  },
  untrash: {
    usage: "rokku untrash <creation>                       restore a creation from the trash",
    async run(config, [ref]) {
      const creation = await findCreation(config, ref, {exact: true, lifecycle: "trashed"});
      if (creation.can_restore === false) fail(`${creation.title} can no longer be restored (${creation.deletion_status ?? "deleted"})`);
      await request(config, "POST /v1/agents/{agent_id}/artifacts/{artifact_id}/restore", {params: of(creation),
        body: {expected_lifecycle_revision: creation.lifecycle_revision}});
      if (creation.artifact_type === "html_app" && creation.static !== true) {
        try {
          const runtime = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/runtime", {params: of(creation)});
          if (runtime.deployment_id) {
            const deployment = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/versions/{version}/deployments/{deployment_id}",
              {params: {...of(creation), version: runtime.artifact_version, deployment_id: runtime.deployment_id}});
            return print(`${creation.title} is back${deployed({deployment})}.`);
          }
          if (runtime.admission_state === "suspended") return print(`${creation.title} is back, but its app is not running yet. Ask Rokku to start it: rokku ask "…"`);
        } catch (error) { process.stderr.write(`(Could not check whether its app is running: ${error.message})\n`); }
      }
      print(`${creation.title} is back.`);
    },
  },
  share: {
    usage: 'rokku share <creation> [--on [--nickname <your name>] | --off | --remove <member>]   share a creation by code; people who join it in the Rokku App can open it',
    async run(config, [ref], flags) {
      const creation = await findCreation(config, ref, {exact: Boolean(flags.on || flags.off || flags.remove)});
      try {
        const current = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/share", {params: of(creation)});
        if (flags.remove) {
          const member = current.members.find(member => member.member_id === flags.remove || member.nickname === flags.remove);
          if (!member) fail(`${flags.remove} has not joined ${creation.title}.`);
          await request(config, "DELETE /v1/agents/{agent_id}/artifacts/{artifact_id}/members/{member_id}", {
            params: {...of(creation), member_id: member.member_id}, query: {expected_revision: current.revision}});
          return print(`Removed ${member.nickname} from ${creation.title}.`);
        }
        if (!flags.on && !flags.off) {
          if (!current.code) return print(`${creation.title} has no share code. Make one with: rokku share ${creation.artifact_id} --on${current.owner_nickname ? "" : ' --nickname "<your name>"'}`);
          print(`Share code for ${creation.title}: ${current.code} (expires ${current.code_expires_at.slice(0, 10)}). ${current.members.length} of ${current.members_max} people joined.`);
          if (current.members.length) print(table(current.members, [["name", m => m.nickname], ["joined", m => when(m.joined_at)]]));
          return;
        }
        if (flags.on && !current.owner_nickname && !flags.nickname)
          usage('The first share code needs the name people will see you as: rokku share <creation> --on --nickname "<your name>"');
        const result = await request(config, "PUT /v1/agents/{agent_id}/artifacts/{artifact_id}/share", {params: of(creation),
          body: {expected_revision: current.revision, state: flags.off ? "revoked" : "active",
            ...(flags.nickname !== undefined ? {owner_nickname: flags.nickname} : {})}});
        print(flags.off ? `${creation.title}'s share code is off. People who already joined keep it; remove them with: rokku share ${creation.artifact_id} --remove <name>` :
          `People can join ${creation.title} with this code: ${result.code} (expires ${result.code_expires_at.slice(0, 10)}).`);
      } catch (error) {
        if (error.details?.reason === "feature_disabled") fail("Sharing is not turned on for your Rokku account yet; nothing changed.");
        throw error;
      }
    },
  },
  usage: {
    usage: "rokku usage <creation> [--month YYYY-MM]       this month's requests, data reads/writes and deployments",
    async run(config, [ref], flags) {
      const creation = await findCreation(config, ref);
      const month = flags.month === undefined ? undefined : String(flags.month);
      if (month !== undefined && !/^\d{4}-\d{2}$/.test(month)) usage("--month looks like 2026-11");
      const result = await request(config, "GET /v1/agents/{agent_id}/artifacts/{artifact_id}/usage", {params: of(creation),
        query: {month: month && `${month}-01`}});
      if (flags.raw) return print(result);
      print(`${creation.title}, month from ${result.month_start}:\n` + table(result.dimensions, [
        ["dimension", d => d.dimension], ["owner", d => d.owner], ["public", d => d.public], ["status", d => d.status]]));
    },
  },
};
