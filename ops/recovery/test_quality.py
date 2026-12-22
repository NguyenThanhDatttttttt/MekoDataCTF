"""All tests use temp code/history and fake systemd/checker evidence; no application requests."""
import base64
import importlib.util
import json
import os
from pathlib import Path
import py_compile
import tempfile
import unittest
from unittest.mock import patch
import quality
import team_agent as agent


def files(code):
    return {'app.py': {'data': base64.b64encode(code.encode()).decode()}}


class StaticTests(unittest.TestCase):
    def test_syntax_is_bad_and_no_source_line_is_returned(self):
        q = quality.inspect(files('bad syntax !!!'), 'web')
        self.assertEqual(q['status'], 'bad')
        self.assertEqual(q['issues'][0]['line'], 1)
        self.assertNotIn('bad syntax !!!', json.dumps(q))

    def test_missing_main_is_bad(self):
        self.assertEqual(quality.inspect({}, 'web')['status'], 'bad')

    def test_commented_login_return_is_warning_not_proof_of_runtime_failure(self):
        source = '@app.route("/login",methods=["GET","POST"])\ndef login():\n if request.method=="GET":\n  return page()\n response=redirect("/")\n # return response\n'
        q = quality.inspect(files(source), 'web')
        self.assertEqual(q['status'], 'warning')
        self.assertEqual(q['issues'][0]['function'], 'login')

    def test_all_branches_return_and_complex_flow_is_not_guessed_bad(self):
        source = '@app.get("/")\ndef f():\n if flag:\n  return 1\n else:\n  return 2\n'
        self.assertEqual(quality.inspect(files(source), 'web')['status'], 'unknown')
        source = '@app.get("/")\ndef f():\n for x in xs:\n  return x\n'
        self.assertEqual(quality.inspect(files(source), 'web')['status'], 'unknown')

    def test_confirmed_error_is_not_erased_by_legacy_success(self):
        q = quality.describe({'verified_at': 999}, {'status':'unknown'}, {'status':'bad','reason':'TypeError'})
        self.assertEqual(q['status'], 'bad')

    def test_legacy_certificate_is_explicitly_historical(self):
        q = quality.describe({'verified_at':999}, {'status':'unknown'})
        self.assertEqual(q['source'], 'legacy_functional')

    def test_runtime_messages_are_redacted(self):
        rows = [{'_SYSTEMD_INVOCATION_ID':'a'*32,'_BOOT_ID':'boot','__MONOTONIC_TIMESTAMP':'200000000',
                 '__REALTIME_TIMESTAMP':'1000000000','MESSAGE':"TypeError: The view function for 'login' did not return a valid response. secret=do-not-publish"}]
        result = quality.runtime_issue(rows, '/opt/app')
        self.assertEqual(result[0]['function'], 'login')
        self.assertNotIn('do-not-publish', json.dumps(result))

    def test_tainted_or_wrong_invocation_cannot_be_linked(self):
        a = {'invocation':'a','boot_id':'boot','monotonic':100,'cache_verified':True}
        self.assertTrue(quality.can_link(a, invocation='a',boot_id='boot',monotonic=150))
        self.assertFalse(quality.can_link(a, invocation='b',boot_id='boot',monotonic=150))
        a['tainted_mono']=100
        self.assertFalse(quality.can_link(a, invocation='a',boot_id='boot',monotonic=150))

    def test_new_traceback_does_not_reuse_old_file_location(self):
        rows=[{'MESSAGE':'File "/opt/app/old.py", line 42'},
              {'MESSAGE':'Traceback (most recent call last):'},
              {'MESSAGE':'TypeError: unrelated framework problem'}]
        self.assertEqual(quality.runtime_issue(rows,'/opt/app'),[])

    def test_old_checks_and_delivery_delay_do_not_certify_new_process(self):
        a={'monotonic':100,'cache_verified':True}
        sample={'source_now':10000,'group':'web'}
        event={'started_at':9900,'duration_ms':100,'task':'sqli'}
        self.assertFalse(quality.accept_check(a,sample,200,event))
        self.assertTrue(quality.accept_check(a,sample,400,event))
        sample['delivery_bound']=400
        self.assertFalse(quality.accept_check(a,sample,400,event))


class AgentTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.source=self.root/'code';self.source.mkdir()
        self.main=self.source/'app.py';self.main.write_text('def serve_pools(): pass\n')
        self.groups={'web':(str(self.source),['example.service'],[8080])}
        self.state={'example.service':{'InvocationID':'a'*32,'ActiveState':'active','MainPID':'123',
                                      'ExecMainStartTimestampMonotonic':'100000000'}}
        self.patches=[patch.object(agent,'GROUPS',self.groups),patch.object(agent,'STORE',self.root/'history'),
                      patch.object(agent,'service_state',side_effect=lambda group:self.state)]
        for p in self.patches:p.start();self.addCleanup(p.stop)
        agent.init();self.meta=agent.capture('web')
        source=agent.read_files('web')
        self.act={'invocation':'a'*32,'digest':agent.digest(source),'at':1,'monotonic':100,'boot_id':'boot',
                  'cache_verified':True,'ctimes':{n:i['ctime_ns'] for n,i in source.items()}}
        agent.write_json(agent.directory('web')/'active.json',{'invocation':self.act['invocation']})
        agent.write_json(agent.directory('web')/('activation-'+self.act['invocation']+'.json'),self.act)

    def events(self,status=101):
        return [{'id':i,'group':'web','task':task,'status':status,'tick':8,'started_at':900+i/10,
                 'duration_ms':100,'finished_at':901+i/10}
                for i,task in enumerate(sorted(quality.TASKS['web']),1)]

    def observe(self,events,**kw):
        with patch.object(agent.time,'monotonic',return_value=500):
            return agent.observe_checks({'events':events,'source_now':1000,'source_id':'test',**kw})

    def test_complete_scheduled_checks_certify_exact_digest(self):
        self.observe(self.events())
        q=agent.read_json(agent.directory('web')/'quality.json')
        self.assertEqual(q['dynamic'][self.act['digest']]['status'],'good')
        self.assertEqual(agent.assessed('web')['last_good'],self.meta['version'])

    def test_last_good_remains_selectable_after_more_than_60_edits(self):
        self.observe(self.events())
        newer=[{**self.meta,'version':'unconfirmed-'+str(i),'digest':str(i).zfill(64),
                'at':self.meta['at']+i+1,'verified_at':None} for i in range(65)]
        agent.write_json(agent.directory('web')/'index.json',newer+[self.meta])
        value=agent.assessed('web')
        self.assertEqual(len(value['versions']),61)
        self.assertEqual(value['last_good'],self.meta['version'])
        self.assertIn(self.meta['version'],[v['version'] for v in value['versions']])

    def test_incomplete_checks_do_not_certify_whole_web_group(self):
        self.observe(self.events()[:1])
        q=agent.read_json(agent.directory('web')/'quality.json')
        self.assertNotIn(self.act['digest'],q['dynamic'])

    def test_network_down_never_labels_source_bad(self):
        self.observe(self.events(status=104))
        q=agent.read_json(agent.directory('web')/'quality.json')
        self.assertNotIn(self.act['digest'],q['dynamic'])
        self.assertEqual(q['last_checker']['status'],104)

    def test_edited_disk_does_not_get_credit_for_loaded_old_code(self):
        self.main.write_text('def serve_pools(): pass\nedited=True\n')
        changed=agent.capture('web')
        self.observe(self.events())
        q=agent.read_json(agent.directory('web')/'quality.json')
        self.assertNotIn(changed['digest'],q['dynamic'])
        self.assertTrue(agent.activation('web')['tainted_mono'])
        self.assertFalse(agent.assessed('web')['activation']['known'])

    def test_pending_pre_start_file_events_do_not_taint_matching_manifest(self):
        agent.taint_activation('web')
        self.assertFalse(agent.activation('web').get('tainted_mono'))

    def test_wrong_invocation_does_not_certify(self):
        self.state['example.service']['InvocationID']='b'*32
        self.observe(self.events())
        self.assertNotIn(self.act['digest'],agent.read_json(agent.directory('web')/'quality.json')['dynamic'])

    def test_confirmed_bad_source_stays_bad_after_up(self):
        agent.write_json(agent.directory('web')/'quality.json',{'dynamic':{self.act['digest']:{'status':'bad'}}})
        self.observe(self.events())
        self.assertEqual(agent.read_json(agent.directory('web')/'quality.json')['dynamic'][self.act['digest']]['status'],'bad')
        with self.assertRaisesRegex(ValueError,'lỗi xác định'):
            agent.restore('web',self.meta['version'])

    def test_restart_provenance_does_not_deadlock_behind_restore_lock(self):
        self.state['example.service'].update(ActiveState='activating',InvocationID='b'*32,MainPID='0')
        with agent.locked():
            agent.record_activation('web')
        self.assertEqual(agent.activation('web')['invocation'],'b'*32)

    def test_stale_timestamp_valid_bytecode_is_not_certified(self):
        self.main.write_text('x=1\n')
        py_compile.compile(str(self.main),doraise=True)
        self.assertTrue(agent.bytecode_consistent('web',agent.read_files('web')))
        old=self.main.stat()
        self.main.write_text('x=2\n')
        os.utime(self.main,ns=(old.st_atime_ns,old.st_mtime_ns))
        self.assertFalse(agent.bytecode_consistent('web',agent.read_files('web')))

    def test_old_event_ids_are_accepted_after_evidence_stream_changes(self):
        self.observe(self.events())
        self.observe(self.events(),source_id='new-stream')
        state=agent.read_json(agent.directory('web')/'quality.json')
        self.assertEqual(state['source_id'],'new-stream')
        self.assertEqual(state['last_event_id'],5)


if __name__=='__main__':
    unittest.main(verbosity=2)
