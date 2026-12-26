package gregochr.cinefilm.people;

import gregochr.cinefilm.people.PeopleDtos.AccessRequest;
import gregochr.cinefilm.people.PeopleDtos.Activities;
import gregochr.cinefilm.people.PeopleDtos.CreateRequest;
import gregochr.cinefilm.people.PeopleDtos.NewPassword;
import gregochr.cinefilm.people.PeopleDtos.People;
import gregochr.cinefilm.people.PeopleDtos.Person;
import gregochr.cinefilm.people.PeopleDtos.SignIns;
import java.time.Instant;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Admin: the viewers. Owner only, as every {@code /api/admin} route is. */
@RestController
public class PeopleController {

    private final PeopleService people;

    private final ActivityService activity;

    /** Creates the controller. */
    public PeopleController(PeopleService people, ActivityService activity) {
        this.people = people;
        this.activity = activity;
    }

    @GetMapping("/api/admin/people")
    People list() {
        return people.list();
    }

    @GetMapping("/api/admin/people/{id}/sign-ins")
    SignIns signIns(@PathVariable long id, @RequestParam(required = false) Integer page,
                    @RequestParam(required = false) Integer size) {
        return people.signIns(id, page, size);
    }

    @GetMapping("/api/admin/people/sign-ins")
    SignIns unknownSignIns(@RequestParam(required = false) Integer page,
                           @RequestParam(required = false) Integer size) {
        return people.unknownSignIns(page, size);
    }

    @DeleteMapping("/api/admin/people/sign-ins")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void clearUnknownSignIns(@RequestParam(required = false) Instant through) {
        people.clearUnknownSignIns(through);
    }

    @GetMapping("/api/admin/people/{id}/activity")
    Activities activity(@PathVariable long id) {
        return activity.of(id);
    }

    @PostMapping("/api/admin/people")
    ResponseEntity<NewPassword> create(@RequestBody CreateRequest request) {
        return once(HttpStatus.CREATED, people.create(request.name(), request.accessUntil()));
    }

    @PostMapping("/api/admin/people/{id}/password")
    ResponseEntity<NewPassword> resetPassword(@PathVariable long id) {
        return once(HttpStatus.OK, people.resetPassword(id));
    }

    @PostMapping("/api/admin/people/{id}/disable")
    Person disable(@PathVariable long id) {
        return people.disable(id);
    }

    @PostMapping("/api/admin/people/{id}/enable")
    Person enable(@PathVariable long id) {
        return people.enable(id);
    }

    @PutMapping("/api/admin/people/{id}/access-until")
    Person setAccessUntil(@PathVariable long id, @RequestBody AccessRequest request) {
        return people.setAccessUntil(id, request.accessUntil());
    }

    @DeleteMapping("/api/admin/people/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(@PathVariable long id) {
        people.delete(id);
    }

    // The one answer that carries a password: nothing keeps a copy of it.
    private static ResponseEntity<NewPassword> once(HttpStatus status, NewPassword body) {
        return ResponseEntity.status(status).cacheControl(CacheControl.noStore()).body(body);
    }
}
