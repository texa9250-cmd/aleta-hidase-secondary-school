const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const subjects = require('../public/grade-subjects');

test('Grade 11 subject lists follow the selected stream', () => {
  assert.deepEqual(subjects.forGrade('11', 'natural'), subjects.NATURAL);
  assert.deepEqual(subjects.forGrade('11', 'social'), subjects.SOCIAL);
  assert.ok(subjects.forGrade('11', 'natural').includes('Agriculture'));
  assert.ok(!subjects.forGrade('11', 'social').includes('Agriculture'));
  assert.ok(subjects.forGrade('11', 'social').includes('Citizenship Education'));
  assert.ok(!subjects.forGrade('11', 'natural').includes('Citizenship Education'));
});

test('both Grade 11 streams only allow subjects shared by both', () => {
  assert.ok(subjects.isValidSubject('11', 'both', 'Mathematics'));
  assert.ok(!subjects.isValidSubject('11', 'both', 'Agriculture'));
  assert.ok(!subjects.isValidSubject('11', 'natural', 'Economics'));
  assert.ok(subjects.isValidSubject('11', 'social', 'Economics'));
});

test('other grade and all-grade subject choices match the portal', () => {
  assert.deepEqual(subjects.forGrade('9'), subjects.COMMON);
  assert.deepEqual(subjects.forGrade('10'), subjects.COMMON);
  assert.deepEqual(subjects.forGrade('12'), subjects.GRADE_12);
  assert.ok(subjects.isValidSubject('all', 'both', 'Agriculture'));
  assert.ok(subjects.isValidSubject('9', 'both', 'All subjects'));
  assert.ok(!subjects.isValidSubject('9', 'both', 'Aptitude'));
});

test('the browser script exposes the same subject catalogue', () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/grade-subjects'), 'utf8'), context);
  assert.ok(context.ALETA_GRADE_SUBJECTS.forGrade('11', 'natural').includes('Agriculture'));
  assert.ok(context.ALETA_GRADE_SUBJECTS.forGrade('11', 'social').includes('Citizenship Education'));
});
